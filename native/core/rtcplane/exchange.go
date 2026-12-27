package rtcplane

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	// BodyChunk is the raw bytes per body frame going up (RTC_BODY_CHUNK): 16 KB
	// is the message size every data channel takes, and the Mac sends its own
	// chunks at the same size (rtc-peer.ts · RTC_CHUNK).
	BodyChunk = 16 * 1024
	// A body going up stops while the channel holds more than bodyHigh bytes not
	// yet sent and goes on at bodyLow (RTC_BODY_HIGH, RTC_BODY_LOW): queued in
	// one go, a big file would hold every ping and keystroke behind it.
	bodyHigh = 1024 * 1024
	bodyLow  = 256 * 1024
	// roomPoll is how often a waiting body looks at the channel again.
	roomPoll = 10 * time.Millisecond
)

// What says where a request ends or what the socket becomes, and the marks only
// the Mac's own bridge may set: it takes every one of these off whatever a
// caller sent (canvas-bridge.ts · FRAMING_HEADERS, rtc-peer.ts · vouched), so
// none of them is sent.
var unsent = map[string]bool{
	"host": true, "content-length": true, "transfer-encoding": true, "connection": true,
	"keep-alive": true, "upgrade": true, "te": true, "trailer": true, "expect": true,
	"x-cookrew-relay": true, "x-cookrew-sealed": true, "x-cookrew-relay-line": true,
	"x-cookrew-device": true, "x-cookrew-device-name": true,
}

// StallReason is how a link ends when a request got no answer, nor did a ping.
const StallReason = "a request got no answer, nor did a ping"

var errBodyClosed = errors.New("rtcplane: read on a closed body")

// exchange is one request in flight, and the body of its answer.
type exchange struct {
	b  *Bridge
	id string
	// headed closes when the head arrives or the exchange fails before it.
	headed chan struct{}

	mu      sync.Mutex
	more    *sync.Cond
	status  int
	header  http.Header
	hasHead bool
	chunks  [][]byte
	ended   bool
	closed  bool
	err     error
	// The stall clock and the request context's watch, and whether they were let go.
	stall     *time.Timer
	stopWatch func() bool
	released  bool
}

// Do sends a request whose URL path and query are the Mac's own (`/api/...`,
// `/~seal/...`): the scheme and host are not read. It returns when the Mac's
// head arrives; the body then streams until the Mac ends it (io.EOF) or gives
// it up (an error). Cancelling the request's context, or closing the body
// before its end, tells the Mac to stop (`end`, as the old console said it).
// It has the shape of seal2.Carrier.Do and of http.RoundTripper.RoundTrip.
func (b *Bridge) Do(req *http.Request) (*http.Response, error) {
	return b.DoPath(req, req.URL.RequestURI())
}

// DoPath is Do with the Mac's path given outright, for a request whose URL is
// the machine's address somewhere else (its relay address).
func (b *Bridge) DoPath(req *http.Request, path string) (*http.Response, error) {
	fail := func(err error) (*http.Response, error) {
		if req.Body != nil {
			req.Body.Close()
		}
		return nil, err
	}
	headers, err := headersOf(req.Header)
	if err != nil {
		return fail(err)
	}
	if !strings.HasPrefix(path, "/") {
		return fail(fmt.Errorf("rtcplane: %q is not a path on the Mac", path))
	}
	ctx := req.Context()
	if err := ctx.Err(); err != nil {
		return fail(err)
	}
	x := &exchange{b: b, headed: make(chan struct{})}
	x.more = sync.NewCond(&x.mu)
	b.mu.Lock()
	if b.err != nil {
		err := b.err
		b.mu.Unlock()
		return fail(err)
	}
	x.id = b.nextID()
	open := Frame{T: TOpen, ID: x.id, Method: req.Method, Path: path, Headers: headers}
	// The Mac drops a frame past its limit without a word; refused here instead.
	if len(Encode(open)) > MaxFrameBytes {
		b.mu.Unlock()
		return fail(errors.New("rtcplane: the request's path and headers are too large for one frame"))
	}
	b.exchanges[x.id] = x
	b.mu.Unlock()

	// No head in a while: is the Mac still there at all?
	stall := time.AfterFunc(b.t.Stall, func() { b.Probe(StallReason) })
	x.arm(stall, context.AfterFunc(ctx, func() { x.hangUp(ctx.Err()) }))

	if err := b.send(open); err != nil {
		x.hangUp(err)
		return fail(err)
	}
	go x.upload(req.Body)

	<-x.headed
	stall.Stop()
	x.mu.Lock()
	defer x.mu.Unlock()
	if !x.hasHead {
		return nil, x.err
	}
	return &http.Response{
		Status: fmt.Sprintf("%d %s", x.status, http.StatusText(x.status)), StatusCode: x.status,
		Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: x.header, Body: x, ContentLength: -1, Request: req,
	}, nil
}

// headersOf is a request's headers as an `open` frame carries them: lower-case
// names, several values of one name joined, and never an encoding (the Mac's
// answer is read as it comes, so it is asked for as it is).
func headersOf(h http.Header) (map[string]string, error) {
	out := map[string]string{}
	for name, values := range h {
		name = strings.ToLower(name)
		if unsent[name] || len(values) == 0 {
			continue
		}
		joint := ", "
		if name == "cookie" {
			joint = "; "
		}
		out[name] = strings.Join(values, joint)
	}
	out["accept-encoding"] = "identity"
	// The Mac takes a frame with more for an attack and never answers it (relay-frame.ts · validHeaders).
	if len(out) > MaxHeaders {
		return nil, fmt.Errorf("rtcplane: %d headers, the Mac takes %d", len(out), MaxHeaders)
	}
	return out, nil
}

// upload sends the request's body, a frame at a time, as fast as the channel
// takes it. The Mac makes the request only when the frame marked done arrives,
// so a request with no body sends one empty frame so marked. It stops, quietly,
// once the exchange is over: the caller gave up or the link closed.
func (x *exchange) upload(body io.ReadCloser) {
	if body != nil {
		defer body.Close()
	}
	buf := make([]byte, BodyChunk)
	for {
		n, err := 0, io.EOF
		if body != nil && body != http.NoBody {
			n, err = io.ReadFull(body, buf)
		}
		last := err == io.EOF || err == io.ErrUnexpectedEOF
		if err != nil && !last {
			x.hangUp(fmt.Errorf("rtcplane: the request's body could not be read: %w", err))
			return
		}
		if !x.room() {
			return
		}
		frame := Frame{T: TBody, ID: x.id, Data: base64.StdEncoding.EncodeToString(buf[:n]), Done: last}
		if err := x.b.send(frame); err != nil {
			x.hangUp(err)
			return
		}
		if last {
			return
		}
	}
}

// room waits while the channel holds too much not yet sent; false when the exchange is over.
func (x *exchange) room() bool {
	if x.b.ch.Buffered() > bodyHigh {
		tick := time.NewTicker(roomPoll)
		defer tick.Stop()
		for x.b.has(x.id) && x.b.ch.Buffered() > bodyLow {
			select {
			case <-x.b.done:
			case <-tick.C:
			}
		}
	}
	return x.b.has(x.id)
}

// arm hands the exchange its two clocks. It may already be over (the link
// closed, the context was done): they are then stopped at once.
func (x *exchange) arm(stall *time.Timer, stopWatch func() bool) {
	x.mu.Lock()
	x.stall, x.stopWatch = stall, stopWatch
	over := x.released
	x.mu.Unlock()
	if over {
		x.release()
	}
}

// release stops the stall clock and the watch on the request's context.
func (x *exchange) release() {
	x.mu.Lock()
	x.released = true
	stall, stopWatch := x.stall, x.stopWatch
	x.mu.Unlock()
	if stall != nil {
		stall.Stop()
	}
	if stopWatch != nil {
		stopWatch()
	}
}

// hangUp ends the exchange from this side: the caller fails with err, and the
// Mac is told once, so it lets go of the request and of what arrived of its body.
func (x *exchange) hangUp(err error) {
	if !x.b.take(x.id) {
		return
	}
	x.fail(err)
	_ = x.b.send(Frame{T: TEnd, ID: x.id})
}

// fail ends the exchange with an error: Do returns it before the head, the body's reader after.
func (x *exchange) fail(err error) {
	x.mu.Lock()
	if x.err == nil && !x.ended {
		x.err = err
		x.chunks = nil
		if !x.hasHead {
			close(x.headed)
		}
	}
	x.more.Broadcast()
	x.mu.Unlock()
	x.release()
}
