package console

import (
	"net/http"
	"sync"
)

// CONNECTIONS THE CONSOLE CAN LEAVE. A phone that slept comes back to connections nobody closed and
// nobody answers on: the mapping behind them is gone, and no reset ever comes. Go's client keeps
// such a connection for as long as anything rides it, and over HTTP/2 everything to the relay rides
// one: a sealed session's posts, its long answer, the registry's own routes. Measured against a line
// that goes silent without closing: nothing answered in 200 s, and closing the idle connections
// closed none, since that one was never idle.
//
// Lines is the default transport until Renew, and from then on a fresh copy of it: a pool of its
// own, so what is asked next dials anew. What still rides the old one finishes there or fails
// there; nothing is cut. A healthy line pays one more connection.
type Lines struct {
	// Base is the transport copied at each Renew; nil is http.DefaultTransport.
	Base *http.Transport

	mu  sync.Mutex
	now http.RoundTripper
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
		l.now = l.base()
	}
	return l.now
}

func (l *Lines) RoundTrip(req *http.Request) (*http.Response, error) {
	return l.current().RoundTrip(req)
}

// Renew leaves the connections held: requests from now on dial new ones.
func (l *Lines) Renew() {
	base, ok := l.base().(*http.Transport)
	if !ok {
		l.CloseIdleConnections() // not a pool of ours to copy: the most that can be asked of it
		return
	}
	fresh := base.Clone()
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
