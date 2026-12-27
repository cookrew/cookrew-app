package console

import (
	"net/http"
	"sync"
	"time"
)

// CONNECTIONS THE CONSOLE CAN LEAVE. A phone that slept comes back to connections nobody closed and
// nobody answers on: the mapping behind them is gone, and no reset ever comes. Go's client keeps
// such a connection for as long as anything rides it, and over HTTP/2 everything to the relay rides
// one: a sealed session's posts, its long answer, the registry's own routes. Measured against a line
// that goes silent without closing: nothing answered in 200 s, and closing the idle connections
// closed none, since that one was never idle.
//
// Lines is a copy of the default transport, and from each Renew on a fresh one: a pool of its own,
// so what is asked next dials anew. What still rides the old one finishes there or fails there;
// nothing is cut. A healthy line pays one more connection.
//
// With nobody to call Renew (the app in front as its line dies), the connection is asked itself: one
// on which nothing was read for PingAfter is pinged, and left when no answer comes within PingWait
// (HTTP/2's own health check). A quiet sealed session is heard from more often than that
// (seal2.QuietPingMs), so a connection that carries one is never pinged: it costs nothing while the
// line lives, and a dead one is left after about a minute, inside the 90 s both ends give a session.
// A browser sends through fetch and none of this is its to set.
type Lines struct {
	// Base is the transport copied; nil is http.DefaultTransport.
	Base *http.Transport
	// PingAfter and PingWait are the health check's two times; zero is LinesPingAfter and LinesPingWait.
	PingAfter, PingWait time.Duration

	mu  sync.Mutex
	now http.RoundTripper
}

const (
	LinesPingAfter = 50 * time.Second
	LinesPingWait  = 10 * time.Second
)

// fresh is a copy of the base with a pool of its own and the health check set.
func (l *Lines) fresh() http.RoundTripper {
	base, ok := l.base().(*http.Transport)
	if !ok {
		return l.base()
	}
	after, wait := l.PingAfter, l.PingWait
	if after == 0 {
		after = LinesPingAfter
	}
	if wait == 0 {
		wait = LinesPingWait
	}
	t := base.Clone()
	h2 := http.HTTP2Config{}
	if t.HTTP2 != nil {
		h2 = *t.HTTP2
	}
	h2.SendPingTimeout, h2.PingTimeout = after, wait
	t.HTTP2 = &h2
	return t
}

func (l *Lines) base() http.RoundTripper {
	if l.Base != nil {
		return l.Base
	}
	return http.DefaultTransport
}

func (l *Lines) current() http.RoundTripper {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.now == nil {
		l.now = l.fresh()
	}
	return l.now
}

func (l *Lines) RoundTrip(req *http.Request) (*http.Response, error) {
	return l.current().RoundTrip(req)
}

// Renew leaves the connections held: requests from now on dial new ones.
func (l *Lines) Renew() {
	if _, ok := l.base().(*http.Transport); !ok {
		l.CloseIdleConnections() // not a pool of ours to copy: the most that can be asked of it
		return
	}
	fresh := l.fresh()
	l.mu.Lock()
	old := l.now
	l.now = fresh
	l.mu.Unlock()
	// The ones left go as they fall idle: now, or when their last request ends (IdleConnTimeout).
	if c, ok := old.(interface{ CloseIdleConnections() }); ok {
		c.CloseIdleConnections()
	}
}

func (l *Lines) CloseIdleConnections() {
	if c, ok := l.current().(interface{ CloseIdleConnections() }); ok {
		c.CloseIdleConnections()
	}
}
