package rtcplane

import (
	"errors"
	"sort"
	"strconv"
	"sync"
	"time"
)

// The old console's clocks (path/rtc-link.ts).
const (
	// PingEvery is the heartbeat: the Mac reaps a console it has not heard from
	// for 60 s (rtc-peer.ts · RTC_SILENT_MS), and the traffic keeps a phone's Wi-Fi path warm.
	PingEvery = 10 * time.Second
	// DeadAfter is how long the Mac may say nothing before the link is over.
	DeadAfter = 30 * time.Second
	// CheckWithin is how soon the Mac must say anything once asked whether it is there.
	CheckWithin = 3 * time.Second
	// StallAfter is how long a request waits for its head before the Mac is asked whether it is there.
	StallAfter = 2500 * time.Millisecond
	// rttsKept is how many pong round trips are kept for RTT.
	rttsKept = 64
)

// ErrClosed is what every request fails with once the link is over; Err wraps it with why.
var ErrClosed = errors.New("rtcplane: the direct link closed")

// ClosedError is how a link ended. errors.Is(err, ErrClosed) is true for it.
type ClosedError struct {
	// Reason is the old console's word for it: "silent", "channel closed",
	// "disconnected", "failed", "closed here", or what Probe was given.
	Reason string
}

func (e *ClosedError) Error() string        { return ErrClosed.Error() + " (" + e.Reason + ")" }
func (e *ClosedError) Is(target error) bool { return target == ErrClosed }

// AbortError is the Mac giving an exchange up (canvas-bridge.ts): "busy",
// "body-too-large", "companion-failed", "line-too-slow".
type AbortError struct{ Reason string }

func (e *AbortError) Error() string { return "rtcplane: the Mac gave up: " + e.Reason }

// Channel is a data channel, as far as the bridge needs one.
type Channel interface {
	// Send hands over one text message; an error when the channel is not open or will not take it.
	Send(text string) error
	// Buffered is how many bytes Send has taken that have not left yet.
	Buffered() uint64
	// Listen is called once, before anything can arrive. message gets each text
	// message in the order it came; closed is told, once, that the channel is
	// gone and why. Neither may be held up: the bridge never blocks in them.
	Listen(message func(text string), closed func(reason string))
	// Close closes the channel and whatever it rides on. Safe to call again.
	Close() error
}

// Timing is the bridge's clocks; a zero member is the old console's value.
type Timing struct {
	Ping, Dead, Check, Stall time.Duration
}

func (t Timing) filled() Timing {
	if t.Ping <= 0 {
		t.Ping = PingEvery
	}
	if t.Dead <= 0 {
		t.Dead = DeadAfter
	}
	if t.Check <= 0 {
		t.Check = CheckWithin
	}
	if t.Stall <= 0 {
		t.Stall = StallAfter
	}
	return t
}

// Bridge carries requests over one channel (rtc-link.ts · connectRtcLink): each
// is an exchange of the relay's frames, told apart by id, so any number run at once.
type Bridge struct {
	ch Channel
	t  Timing

	ready chan struct{}
	done  chan struct{}

	mu        sync.Mutex
	exchanges map[string]*exchange
	next      uint64
	via       string
	isReady   bool
	err       error
	heard     time.Time
	rtts      []time.Duration
	pongs     map[float64]chan time.Duration
	asking    *probe
}

// probe is one question to the Mac: is it there?
type probe struct {
	settled chan struct{}
	alive   bool
	timer   *time.Timer
}

// NewBridge runs the bridge protocol over ch. The Mac's first frame names the
// link (WaitReady, Via); the heartbeat starts with it.
func NewBridge(ch Channel, timing Timing) *Bridge {
	b := &Bridge{
		ch: ch, t: timing.filled(),
		ready: make(chan struct{}), done: make(chan struct{}),
		exchanges: map[string]*exchange{}, pongs: map[float64]chan time.Duration{},
		heard: time.Now(),
	}
	ch.Listen(b.receive, b.shut)
	return b
}

// Ready closes when the Mac has named the link.
func (b *Bridge) Ready() <-chan struct{} { return b.ready }

// Via is what the link runs on, as the Mac named it in its `ready` frame: the
// address it answered on, "direct:stun", "turn:<node>", or "unknown" (Classify).
func (b *Bridge) Via() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.via
}

// Done closes when the link is over, however it ended.
func (b *Bridge) Done() <-chan struct{} { return b.done }

// Err is why the link ended (a *ClosedError), nil while it is open.
func (b *Bridge) Err() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.err
}

// Close ends the link here. Requests in flight fail with ErrClosed.
func (b *Bridge) Close() { b.shut("closed here") }

// RTT is the pong round trips kept: the median and the worst; false when none came.
func (b *Bridge) RTT() (p50, max time.Duration, ok bool) {
	b.mu.Lock()
	sorted := append([]time.Duration(nil), b.rtts...)
	b.mu.Unlock()
	if len(sorted) == 0 {
		return 0, 0, false
	}
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	return sorted[len(sorted)/2], sorted[len(sorted)-1], true
}

// shut ends the link once. Done closes FIRST, then the requests in flight fail:
// whoever holds the link moves off it before those failures are counted against it.
func (b *Bridge) shut(reason string) {
	b.mu.Lock()
	if b.err != nil {
		b.mu.Unlock()
		return
	}
	err := &ClosedError{Reason: reason}
	b.err = err
	inFlight := b.exchanges
	b.exchanges = map[string]*exchange{}
	asked := b.asking
	b.asking = nil
	close(b.done)
	b.mu.Unlock()
	if asked != nil {
		asked.timer.Stop()
		close(asked.settled)
	}
	for _, x := range inFlight {
		x.fail(err)
	}
	_ = b.ch.Close()
}

func (b *Bridge) send(f Frame) error {
	select {
	case <-b.done:
		return b.Err()
	default:
	}
	return b.ch.Send(Encode(f))
}

// take forgets an exchange; true when it was still open, so its end is said once.
func (b *Bridge) take(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	_, open := b.exchanges[id]
	delete(b.exchanges, id)
	return open
}

func (b *Bridge) has(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	_, open := b.exchanges[id]
	return open
}

// receive is one message off the channel. It never blocks: on js/wasm pion
// hands each message to a goroutine of its own, and they stay in order only
// because none of them waits (datachannel_js.go · OnMessage).
func (b *Bridge) receive(text string) {
	b.mu.Lock()
	b.heard = time.Now()
	asked := b.asking
	b.asking = nil
	b.mu.Unlock()
	if asked != nil {
		asked.timer.Stop()
		asked.alive = true
		close(asked.settled)
	}
	f, ok := Decode(text)
	if !ok {
		return
	}
	switch f.T {
	case TReady:
		b.mu.Lock()
		first := !b.isReady && b.err == nil
		if first {
			b.isReady, b.via = true, f.Name
			close(b.ready)
		}
		b.mu.Unlock()
		if first {
			go b.beat()
		}
	case TPong:
		rtt := max(0, time.Duration(float64(time.Now().UnixMilli())-f.At)*time.Millisecond)
		b.mu.Lock()
		if b.rtts = append(b.rtts, rtt); len(b.rtts) > rttsKept {
			b.rtts = b.rtts[1:]
		}
		waiting := b.pongs[f.At]
		delete(b.pongs, f.At)
		b.mu.Unlock()
		if waiting != nil {
			waiting <- rtt
		}
	case THead, TChunk, TEnd, TAbort:
		b.mu.Lock()
		x := b.exchanges[f.ID]
		if x != nil && (f.T == TEnd || f.T == TAbort) {
			delete(b.exchanges, f.ID)
		}
		b.mu.Unlock()
		if x != nil {
			x.frame(f)
		}
	}
}

// nextID names the next exchange as the old console did: r1, r2, ... in base 36.
func (b *Bridge) nextID() string {
	b.next++
	return "r" + strconv.FormatUint(b.next, 36)
}
