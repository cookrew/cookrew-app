package console

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
)

// THE RELAY AT REST (owner 2026-12-23). The phone app out of sight keeps running, for its line of
// notifications (core/noteline). Everything else it asks of a machine while on screen would go on
// too: a canvas's stream is half a megabyte a minute, and its direct line speaks every few seconds.
// At rest those streams end and what is asked waits; the app back on the screen lets it all go, and
// each stream starts again from a snapshot, as after any dropped line. A request marked Quiet goes
// at any time, and an answer that is not a stream (a file on its way) is let finish.

type quietKey struct{}

// Quiet marks a context whose requests go while the relay rests.
func Quiet(ctx context.Context) context.Context { return context.WithValue(ctx, quietKey{}, true) }

func isQuiet(ctx context.Context) bool { return ctx.Value(quietKey{}) != nil }

type restState struct {
	mu      sync.Mutex
	awake   chan struct{} // closed when it wakes; nil while awake
	falling chan struct{} // closed when it next goes to rest
	streams map[*restBody]struct{}
}

// Rest puts the relay to rest, or wakes it.
func (r *Relay) Rest(on bool) { r.rest.set(on) }

func (s *restState) set(on bool) {
	s.mu.Lock()
	if on == (s.awake != nil) {
		s.mu.Unlock()
		return
	}
	if !on {
		close(s.awake)
		s.awake = nil
		s.mu.Unlock()
		return
	}
	s.awake = make(chan struct{})
	if s.falling != nil {
		close(s.falling)
		s.falling = nil
	}
	open := s.streams
	s.streams = nil
	s.mu.Unlock()
	for b := range open {
		_ = b.ReadCloser.Close()
	}
}

// Resting says whether it rests now.
func (r *Relay) Resting() bool { return r.rest.resting() }

func (s *restState) resting() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.awake != nil
}

// wait holds until the relay is awake, or ctx ends.
func (s *restState) wait(ctx context.Context) error {
	s.mu.Lock()
	awake := s.awake
	s.mu.Unlock()
	if awake == nil {
		return nil
	}
	select {
	case <-awake:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// asleep is closed as the relay next goes to rest; closed already while it rests.
func (s *restState) asleep() <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.awake != nil {
		done := make(chan struct{})
		close(done)
		return done
	}
	if s.falling == nil {
		s.falling = make(chan struct{})
	}
	return s.falling
}

// restBody is a stream that ends as the relay goes to rest.
type restBody struct {
	io.ReadCloser
	s *restState
}

func (b *restBody) Close() error {
	b.s.mu.Lock()
	delete(b.s.streams, b)
	b.s.mu.Unlock()
	return b.ReadCloser.Close()
}

func (s *restState) hold(body io.ReadCloser) io.ReadCloser {
	b := &restBody{ReadCloser: body, s: s}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.awake != nil { // it went to rest as this one opened
		_ = body.Close()
		return b
	}
	if s.streams == nil {
		s.streams = map[*restBody]struct{}{}
	}
	s.streams[b] = struct{}{}
	return b
}

// rested sends one request to a machine unless the relay rests.
func (r *Relay) rested(req *http.Request) (*http.Response, error) {
	if isQuiet(req.Context()) {
		return r.send(req)
	}
	if err := r.rest.wait(req.Context()); err != nil {
		if req.Body != nil {
			_ = req.Body.Close()
		}
		return nil, err
	}
	res, err := r.send(req)
	if err == nil && strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		res.Body = r.rest.hold(res.Body)
	}
	return res, err
}

// Renew asks every sealed session's long answer again, sends again what it has on the line, and
// makes again a handshake under way, on new connections: the network under them changed, or the phone slept and nobody says whether the
// old ones still carry (lines.go). First the connections are left, so what is asked anew dials.
func (r *Relay) Renew() {
	if lines, ok := r.transport().(interface{ Renew() }); ok {
		lines.Renew()
	}
	r.mu.Lock()
	links := make([]*sealLink, 0, len(r.links))
	for _, l := range r.links {
		links = append(links, l)
		if l.again != nil { // a handshake under way began on what was just left: made again (relay.go · shaken)
			l.moved = true
			l.again()
		}
	}
	r.mu.Unlock()
	for _, l := range links {
		select {
		case <-l.done:
			if l.link != nil {
				l.link.Rehome()
			}
		default:
		}
	}
	for _, t := range []http.RoundTripper{r.transport(), http.DefaultTransport} {
		if c, ok := t.(interface{ CloseIdleConnections() }); ok {
			c.CloseIdleConnections()
		}
	}
}
