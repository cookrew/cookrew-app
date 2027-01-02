package source

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"net/url"
	"strings"
	"sync"
)

// A browser card's live view (main/browser-cast-ipc.ts). On the desktop the
// daemon makes a MessageChannel and hands one end to the owner window; across
// the owner link that end is a numbered port (main/daemon/owner-ports.ts):
//
//	daemon -> owner   $port:open [id, "browser-stream:port", {nonce}]
//	                  $port:message [id, data]      data: ready, frame{seq, jpeg}, viewport-state…
//	                  $port:close [id]
//	owner -> daemon   $port:message [id, data]      viewport-offer, painted{seq}, input…
//	                  $port:close [id]

// CastHandlers receive one card's stream; they run on the source's goroutine.
type CastHandlers struct {
	OnOpen    func()
	OnMessage func(map[string]any)
	OnClose   func()
	// A line across a network says two things more (bridge_line.go); either may be nil. OnBeat is the
	// machine's beat, once a second and in order with its messages: all it sent before is here.
	// OnResuming is the line dropped and dialled again (true), then back (false); it is still open.
	OnBeat     func()
	OnResuming func(on bool)
	// H264 is said as such a line is dialled: the view decodes it, and the machine need send no JPEG first.
	H264 bool
	// Preview is said with it by a view that has no picture of a screen to show meanwhile: it is
	// sent a small one before the first key frame.
	Preview bool
	// Ask is how large and how sharp the view shows the picture, asked once as such a line is dialled and
	// said in the address it dials: the machine makes its first picture for it. It may wait a moment for
	// the view to know, and ends with ctx; nil, or an answer with no size, says nothing, as a view from
	// before this.
	Ask func(ctx context.Context) CastAsk
}

// CastAsk is a view's first viewport-offer: its box in points, and the scale the offer says (0: none).
type CastAsk struct {
	W, H  int
	Scale float64
}

// CastLine is an open stream: what the view says to the page's cast.
type CastLine interface {
	Send(msg map[string]any)
	Close()
}

// Casts is what a source offers a browser card's view.
type Casts interface {
	OpenCast(browserID string, h CastHandlers) CastLine
	// BrowserStill is a recent picture of the card's page (JPEG), for a view with no live line.
	BrowserStill(ctx context.Context, browserID string) ([]byte, error)
}

type ownerPort struct {
	o      *Owner
	h      CastHandlers
	mu     sync.Mutex
	id     float64
	open   bool
	closed bool
	queued []map[string]any
}

func nonce() string {
	b := make([]byte, 12)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func (o *Owner) OpenCast(browserID string, h CastHandlers) CastLine {
	return o.openPort(h, func(n string) error { return o.Link.Send("browser-stream:open", browserID, n) })
}

// openPort asks main for a port (ask sends the request with its nonce): the
// answer arrives as $port:open carrying that nonce, and h hears the port.
func (o *Owner) openPort(h CastHandlers, ask func(nonce string) error) CastLine {
	p := &ownerPort{o: o, h: h}
	n := nonce()
	o.mu.Lock()
	if o.portWaiters == nil {
		o.portWaiters = map[string]*ownerPort{}
		o.portsOpen = map[float64]*ownerPort{}
	}
	o.portWaiters[n] = p
	o.mu.Unlock()
	if err := ask(n); err != nil {
		o.mu.Lock()
		delete(o.portWaiters, n)
		o.mu.Unlock()
		p.end()
	}
	return p
}

// dispatchPort routes the relayed ports' frames. True when it was one.
func (o *Owner) dispatchPort(channel string, args []any) bool {
	switch channel {
	case "$port:open", "$port:message", "$port:close":
	default:
		return false
	}
	if len(args) == 0 {
		return true
	}
	id, _ := args[0].(float64)
	o.mu.Lock()
	switch channel {
	case "$port:open":
		var n string
		if len(args) > 2 {
			if m, ok := args[2].(map[string]any); ok {
				n, _ = m["nonce"].(string)
			}
		}
		p := o.portWaiters[n]
		delete(o.portWaiters, n)
		if p == nil {
			o.mu.Unlock()
			o.Link.Send("$port:close", id) // nobody asked for it
			return true
		}
		o.portsOpen[id] = p
		o.mu.Unlock()
		p.attach(id)
	case "$port:message":
		p := o.portsOpen[id]
		o.mu.Unlock()
		if p == nil || len(args) < 2 {
			return true
		}
		msg, _ := args[1].(map[string]any)
		if msg == nil {
			return true
		}
		if msg["t"] == "bye" {
			p.Close()
			return true
		}
		if p.h.OnMessage != nil {
			p.h.OnMessage(msg)
		}
	case "$port:close":
		p := o.portsOpen[id]
		delete(o.portsOpen, id)
		o.mu.Unlock()
		if p != nil {
			p.end()
		}
	}
	return true
}

func (p *ownerPort) attach(id float64) {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		p.o.Link.Send("$port:close", id)
		return
	}
	p.id, p.open = id, true
	queued := p.queued
	p.queued = nil
	p.mu.Unlock()
	for _, m := range queued {
		p.o.Link.Send("$port:message", id, m)
	}
	if p.h.OnOpen != nil {
		p.h.OnOpen()
	}
}

func (p *ownerPort) Send(msg map[string]any) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case p.closed:
	case !p.open:
		p.queued = append(p.queued, msg)
	default:
		p.o.Link.Send("$port:message", p.id, msg)
	}
}

// Close closes this end; the other is told.
func (p *ownerPort) Close() {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	open, id := p.open, p.id
	p.mu.Unlock()
	if open {
		p.o.mu.Lock()
		delete(p.o.portsOpen, id)
		p.o.mu.Unlock()
		p.o.Link.Send("$port:close", id)
	}
	if p.h.OnClose != nil {
		p.h.OnClose()
	}
}

// end is the other end closing.
func (p *ownerPort) end() {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	p.mu.Unlock()
	if p.h.OnClose != nil {
		p.h.OnClose()
	}
}

func (o *Owner) BrowserStill(ctx context.Context, id string) ([]byte, error) {
	data, err := o.Link.Invoke(ctx, "browser:snapshot", id)
	if err != nil {
		return nil, err
	}
	s, _ := data.(string)
	return dataURLBytes(s), nil
}

// ── the console ──────────────────────────────────────────────────────────

// OpenCast is the console's line: the cast's socket bridged over the relay's
// event stream and POSTs (bridge_line.go), as a phone on cookrew.dev has it.
func (r *Remote) OpenCast(browserID string, h CastHandlers) CastLine {
	return openBridge(r.API, browserID, h)
}

// BrowserStill reads /api/browser/:id/thumb (browser-thumb-cache.ts).
func (r *Remote) BrowserStill(ctx context.Context, id string) ([]byte, error) {
	return r.API.Bytes(ctx, "/api/browser/"+url.PathEscape(id)+"/thumb")
}

// dataURLBytes is a data: URL's payload ("" or not base64: nil).
func dataURLBytes(s string) []byte {
	head, data, ok := strings.Cut(s, ",")
	if !ok || !strings.HasSuffix(head, ";base64") {
		return nil
	}
	b, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return nil
	}
	return b
}
