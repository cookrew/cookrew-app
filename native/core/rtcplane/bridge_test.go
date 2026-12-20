package rtcplane

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeMac is the far end of an in-memory channel: the test reads what the
// console sent and answers as the Mac's bridge would (canvas-bridge.ts).
type fakeMac struct {
	t        *testing.T
	sent     chan Frame
	buffered atomic.Uint64

	// order keeps the Mac's frames one after another; mu guards the rest.
	order   sync.Mutex
	mu      sync.Mutex
	message func(string)
	closed  func(string)
	gone    bool
	// pongs: answer every ping, as the Mac does.
	pongs atomic.Bool
	pings atomic.Int32
}

func (m *fakeMac) Send(text string) error {
	m.mu.Lock()
	gone := m.gone
	m.mu.Unlock()
	if gone {
		return errors.New("the channel is closed")
	}
	f, ok := Decode(text)
	if !ok {
		m.t.Errorf("the console sent what the Mac cannot read: %.120s", text)
		return nil
	}
	if f.T == TPing {
		m.pings.Add(1)
		if m.pongs.Load() {
			go m.say(Frame{T: TPong, At: f.At})
		}
		return nil
	}
	m.sent <- f
	return nil
}

func (m *fakeMac) Buffered() uint64 { return m.buffered.Load() }

func (m *fakeMac) Listen(message func(string), closed func(string)) {
	m.mu.Lock()
	m.message, m.closed = message, closed
	m.mu.Unlock()
}

func (m *fakeMac) Close() error {
	m.mu.Lock()
	m.gone = true
	m.mu.Unlock()
	return nil
}

// say delivers one of the Mac's frames, in order.
func (m *fakeMac) say(f Frame) {
	m.order.Lock()
	defer m.order.Unlock()
	m.mu.Lock()
	message, gone := m.message, m.gone
	m.mu.Unlock()
	if !gone {
		message(Encode(f))
	}
}

// drop is the channel closing under the console.
func (m *fakeMac) drop() {
	m.mu.Lock()
	closed := m.closed
	m.mu.Unlock()
	closed("channel closed")
}

// next is the next frame the console sent that is not a ping.
func (m *fakeMac) next() Frame {
	m.t.Helper()
	select {
	case f := <-m.sent:
		return f
	case <-time.After(3 * time.Second):
		m.t.Fatal("the console sent nothing")
		return Frame{}
	}
}

// quiet fails when the console sends anything within the wait.
func (m *fakeMac) quiet(wait time.Duration) {
	m.t.Helper()
	select {
	case f := <-m.sent:
		m.t.Fatalf("the console sent %+v, and should have sent nothing", f)
	case <-time.After(wait):
	}
}

// request reads one whole request off the channel: its open frame and its body.
func (m *fakeMac) request() (Frame, []byte) {
	m.t.Helper()
	open := m.next()
	if open.T != TOpen {
		m.t.Fatalf("expected an open frame, got %+v", open)
	}
	var body []byte
	for {
		f := m.next()
		if f.T != TBody || f.ID != open.ID {
			m.t.Fatalf("expected a body frame of %s, got %+v", open.ID, f)
		}
		raw, err := base64.StdEncoding.DecodeString(f.Data)
		if err != nil || len(raw) > BodyChunk {
			m.t.Fatalf("a body frame of %d bytes (%v)", len(raw), err)
		}
		body = append(body, raw...)
		if f.Done {
			return open, body
		}
	}
}

func (m *fakeMac) answer(id string, status int, headers map[string]string, chunks ...string) {
	m.say(Frame{T: THead, ID: id, Status: status, Headers: headers})
	for _, chunk := range chunks {
		m.say(Frame{T: TChunk, ID: id, Data: base64.StdEncoding.EncodeToString([]byte(chunk))})
	}
	m.say(Frame{T: TEnd, ID: id})
}

// quick is clocks no test waits on.
var quick = Timing{Ping: time.Hour, Dead: time.Hour, Check: time.Hour, Stall: time.Hour}

func newLink(t *testing.T, timing Timing) (*Bridge, *fakeMac) {
	t.Helper()
	mac := &fakeMac{t: t, sent: make(chan Frame, 4096)}
	mac.pongs.Store(true)
	b := NewBridge(mac, timing)
	mac.say(Frame{T: TReady, Name: "192.168.1.20"})
	select {
	case <-b.Ready():
	case <-time.After(time.Second):
		t.Fatal("never ready")
	}
	t.Cleanup(b.Close)
	return b, mac
}

func get(t *testing.T, ctx context.Context, path string) *http.Request {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://relay.invalid"+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	return req
}

// do runs a request aside and hands back its outcome.
type outcome struct {
	res *http.Response
	err error
}

func do(b *Bridge, req *http.Request) <-chan outcome {
	out := make(chan outcome, 1)
	go func() {
		res, err := b.Do(req)
		out <- outcome{res, err}
	}()
	return out
}

func wait(t *testing.T, out <-chan outcome) outcome {
	t.Helper()
	select {
	case o := <-out:
		return o
	case <-time.After(3 * time.Second):
		t.Fatal("the request never returned")
		return outcome{}
	}
}

func TestBridgeSimpleRequest(t *testing.T) {
	b, mac := newLink(t, quick)
	if b.Via() != "192.168.1.20" || Classify(b.Via()) != LAN {
		t.Fatalf("via %q", b.Via())
	}
	req := get(t, context.Background(), "/api/state?full=1")
	req.Header.Set("Authorization", "Bearer pairing")
	req.Header.Add("Accept", "text/plain")
	req.Header.Add("Accept", "application/json")
	req.Header.Set("Connection", "keep-alive")
	req.Header.Set("X-Cookrew-Relay", "1")
	req.Header.Set("X-Cookrew-Device", "someone-else")
	req.Header.Set("Accept-Encoding", "gzip")
	out := do(b, req)

	open, body := mac.request()
	want := map[string]string{"authorization": "Bearer pairing", "accept": "text/plain, application/json", "accept-encoding": "identity"}
	if open.ID != "r1" || open.Method != "GET" || open.Path != "/api/state?full=1" || len(body) != 0 {
		t.Fatalf("the open frame: %+v, body %d", open, len(body))
	}
	if len(open.Headers) != len(want) {
		t.Fatalf("the headers sent: %v", open.Headers)
	}
	for name, value := range want {
		if open.Headers[name] != value {
			t.Fatalf("header %s: %q", name, open.Headers[name])
		}
	}
	mac.answer(open.ID, 200, map[string]string{
		"content-type": "application/json", "content-length": "9", "content-encoding": "gzip", "set-cookie": "a=1\nb=2",
	}, `{"ok":`, `true}`)

	o := wait(t, out)
	if o.err != nil {
		t.Fatal(o.err)
	}
	got, err := io.ReadAll(o.res.Body)
	if err != nil || string(got) != `{"ok":true}` {
		t.Fatalf("the body: %q, %v", got, err)
	}
	h := o.res.Header
	if o.res.StatusCode != 200 || h.Get("Content-Type") != "application/json" || h.Get("Content-Length") != "" || h.Get("Content-Encoding") != "" {
		t.Fatalf("the head: %d %v", o.res.StatusCode, h)
	}
	if cookies := h.Values("Set-Cookie"); len(cookies) != 2 || cookies[0] != "a=1" || cookies[1] != "b=2" {
		t.Fatalf("the cookies: %q", cookies)
	}
	// It ended by itself: closing the body says nothing more to the Mac.
	o.res.Body.Close()
	mac.quiet(50 * time.Millisecond)
}

func TestBridgeRequestBodyGoesUpInFrames(t *testing.T) {
	b, mac := newLink(t, quick)
	for _, size := range []int{5, BodyChunk, 2*BodyChunk + 8000} {
		payload := bytes.Repeat([]byte{byte(size)}, size)
		req, _ := http.NewRequest(http.MethodPost, "https://relay.invalid/~seal/up?s=abc", io.NopCloser(bytes.NewReader(payload)))
		req.Header.Set("content-type", "application/octet-stream")
		out := do(b, req)
		open, body := mac.request()
		if open.Method != "POST" || open.Path != "/~seal/up?s=abc" || open.Headers["content-type"] != "application/octet-stream" {
			t.Fatalf("the open frame: %+v", open)
		}
		if !bytes.Equal(body, payload) {
			t.Fatalf("%d bytes went up, %d arrived", size, len(body))
		}
		mac.answer(open.ID, 204, map[string]string{})
		o := wait(t, out)
		if o.err != nil || o.res.StatusCode != 204 {
			t.Fatalf("%v", o)
		}
		if rest, err := io.ReadAll(o.res.Body); err != nil || len(rest) != 0 {
			t.Fatalf("a 204 with a body: %q, %v", rest, err)
		}
	}
}

func TestBridgeBodyWaitsForRoom(t *testing.T) {
	b, mac := newLink(t, quick)
	mac.buffered.Store(bodyHigh + 1)
	req, _ := http.NewRequest(http.MethodPost, "https://relay.invalid/api/attachments", strings.NewReader("held"))
	out := do(b, req)
	if open := mac.next(); open.T != TOpen {
		t.Fatalf("%+v", open)
	}
	// The channel is full: the body waits, and at the low mark it goes.
	mac.quiet(60 * time.Millisecond)
	mac.buffered.Store(bodyLow + 1)
	mac.quiet(60 * time.Millisecond)
	mac.buffered.Store(bodyLow)
	if f := mac.next(); f.T != TBody || !f.Done || f.Data != base64.StdEncoding.EncodeToString([]byte("held")) {
		t.Fatalf("%+v", f)
	}
	mac.answer("r1", 200, map[string]string{})
	wait(t, out).res.Body.Close()
}

func TestBridgeStreamsTheAnswer(t *testing.T) {
	b, mac := newLink(t, quick)
	out := do(b, get(t, context.Background(), "/~seal/down?s=abc&from=0"))
	open, _ := mac.request()
	mac.say(Frame{T: THead, ID: open.ID, Status: 200, Headers: map[string]string{"content-type": "text/event-stream"}})
	o := wait(t, out) // the head is enough: nothing of the body has come yet
	if o.err != nil {
		t.Fatal(o.err)
	}
	buf := make([]byte, 64)
	for _, piece := range []string{"one", "two", "three"} {
		mac.say(Frame{T: TChunk, ID: open.ID, Data: base64.StdEncoding.EncodeToString([]byte(piece))})
		n, err := o.res.Body.Read(buf)
		if err != nil || string(buf[:n]) != piece {
			t.Fatalf("read %q, %v; want %q", buf[:n], err, piece)
		}
	}
	// Nothing more yet: a read waits rather than ending.
	read := make(chan error, 1)
	go func() { _, err := o.res.Body.Read(buf); read <- err }()
	select {
	case err := <-read:
		t.Fatalf("a read returned with nothing to read: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	mac.say(Frame{T: TEnd, ID: open.ID})
	if err := <-read; err != io.EOF {
		t.Fatalf("the end read as %v", err)
	}
}

func TestBridgeRunsRequestsSideBySide(t *testing.T) {
	b, mac := newLink(t, quick)
	first := do(b, get(t, context.Background(), "/api/a"))
	a, _ := mac.request()
	second := do(b, get(t, context.Background(), "/api/b"))
	c, _ := mac.request()
	if a.ID == c.ID || a.Path != "/api/a" || c.Path != "/api/b" {
		t.Fatalf("%+v %+v", a, c)
	}
	// Answered the other way round, and in pieces that cross.
	mac.say(Frame{T: THead, ID: c.ID, Status: 201, Headers: map[string]string{}})
	mac.say(Frame{T: THead, ID: a.ID, Status: 200, Headers: map[string]string{}})
	mac.say(Frame{T: TChunk, ID: a.ID, Data: base64.StdEncoding.EncodeToString([]byte("for a, "))})
	mac.say(Frame{T: TChunk, ID: c.ID, Data: base64.StdEncoding.EncodeToString([]byte("for b"))})
	mac.say(Frame{T: TChunk, ID: a.ID, Data: base64.StdEncoding.EncodeToString([]byte("again"))})
	mac.say(Frame{T: TEnd, ID: c.ID})
	mac.say(Frame{T: TEnd, ID: a.ID})
	oa, ob := wait(t, first), wait(t, second)
	if oa.err != nil || ob.err != nil || oa.res.StatusCode != 200 || ob.res.StatusCode != 201 {
		t.Fatalf("%v %v", oa, ob)
	}
	ra, _ := io.ReadAll(oa.res.Body)
	rb, _ := io.ReadAll(ob.res.Body)
	if string(ra) != "for a, again" || string(rb) != "for b" {
		t.Fatalf("%q %q", ra, rb)
	}
}

func TestBridgeMacGivesUp(t *testing.T) {
	b, mac := newLink(t, quick)
	// Before the head: the request itself fails, with the Mac's reason.
	out := do(b, get(t, context.Background(), "/api/a"))
	open, _ := mac.request()
	mac.say(Frame{T: TAbort, ID: open.ID, Reason: "busy"})
	var gaveUp *AbortError
	if o := wait(t, out); !errors.As(o.err, &gaveUp) || gaveUp.Reason != "busy" {
		t.Fatalf("%v", o.err)
	}
	// After it: the body's reader fails, and what had arrived is not handed on as if whole.
	out = do(b, get(t, context.Background(), "/api/b"))
	open, _ = mac.request()
	mac.say(Frame{T: THead, ID: open.ID, Status: 200, Headers: map[string]string{}})
	mac.say(Frame{T: TChunk, ID: open.ID, Data: base64.StdEncoding.EncodeToString([]byte("half"))})
	mac.say(Frame{T: TAbort, ID: open.ID, Reason: "companion-failed"})
	o := wait(t, out)
	if _, err := io.ReadAll(o.res.Body); !errors.As(err, &gaveUp) || gaveUp.Reason != "companion-failed" {
		t.Fatalf("%v", err)
	}
	// The Mac ended both: nothing is said back, and the link is as it was.
	o.res.Body.Close()
	mac.quiet(50 * time.Millisecond)
	if b.Err() != nil {
		t.Fatal(b.Err())
	}
}

func TestBridgeCallerGivesUp(t *testing.T) {
	b, mac := newLink(t, quick)
	// The context ends before the head: the request fails with it, and the Mac is told `end`.
	ctx, cancel := context.WithCancel(context.Background())
	out := do(b, get(t, ctx, "/api/slow"))
	open, _ := mac.request()
	cancel()
	if o := wait(t, out); !errors.Is(o.err, context.Canceled) {
		t.Fatalf("%v", o.err)
	}
	if f := mac.next(); f.T != TEnd || f.ID != open.ID {
		t.Fatalf("the Mac was told %+v", f)
	}
	// A head that crosses it on the way is for nobody.
	mac.answer(open.ID, 200, map[string]string{}, "late")

	// The context ends after the head: the body's reader fails with it, and the Mac is told once.
	ctx, cancel = context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	out = do(b, get(t, ctx, "/api/stream"))
	open, _ = mac.request()
	mac.say(Frame{T: THead, ID: open.ID, Status: 200, Headers: map[string]string{}})
	o := wait(t, out)
	if _, err := io.ReadAll(o.res.Body); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("%v", err)
	}
	if f := mac.next(); f.T != TEnd || f.ID != open.ID {
		t.Fatalf("the Mac was told %+v", f)
	}
	o.res.Body.Close()
	mac.quiet(50 * time.Millisecond)

	// The body is closed before its end: the Mac is told `end`, and a read then fails.
	out = do(b, get(t, context.Background(), "/api/stream"))
	open, _ = mac.request()
	mac.say(Frame{T: THead, ID: open.ID, Status: 200, Headers: map[string]string{}})
	o = wait(t, out)
	o.res.Body.Close()
	if f := mac.next(); f.T != TEnd || f.ID != open.ID {
		t.Fatalf("the Mac was told %+v", f)
	}
	if _, err := o.res.Body.Read(make([]byte, 1)); err == nil || err == io.EOF {
		t.Fatalf("a read on a closed body: %v", err)
	}
	o.res.Body.Close()
	mac.quiet(50 * time.Millisecond)

	// A context already done sends nothing at all.
	if _, err := b.Do(get(t, ctx, "/api/never")); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("%v", err)
	}
	mac.quiet(30 * time.Millisecond)
}

func TestBridgeHeartbeat(t *testing.T) {
	b, mac := newLink(t, Timing{Ping: 15 * time.Millisecond, Dead: 90 * time.Millisecond, Check: time.Hour, Stall: time.Hour})
	// The Mac answers: well past Dead the link is still up, and the round trips are kept.
	time.Sleep(250 * time.Millisecond)
	if b.Err() != nil || mac.pings.Load() < 5 {
		t.Fatalf("after %d pings: %v", mac.pings.Load(), b.Err())
	}
	if _, _, ok := b.RTT(); !ok {
		t.Fatal("no round trip kept")
	}
	out := do(b, get(t, context.Background(), "/api/held"))
	mac.request()
	// The Mac goes quiet: the link is over within Dead and a ping or two.
	mac.pongs.Store(false)
	select {
	case <-b.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("a silent Mac kept its link")
	}
	var closed *ClosedError
	if !errors.As(b.Err(), &closed) || closed.Reason != "silent" || !errors.Is(b.Err(), ErrClosed) {
		t.Fatalf("%v", b.Err())
	}
	if o := wait(t, out); !errors.Is(o.err, ErrClosed) {
		t.Fatalf("the request in flight: %v", o.err)
	}
	if _, err := b.Do(get(t, context.Background(), "/api/after")); !errors.Is(err, ErrClosed) {
		t.Fatalf("a request on a closed link: %v", err)
	}
}

func TestBridgeChannelClosesMidAnswer(t *testing.T) {
	b, mac := newLink(t, quick)
	out := do(b, get(t, context.Background(), "/api/stream"))
	open, _ := mac.request()
	mac.say(Frame{T: THead, ID: open.ID, Status: 200, Headers: map[string]string{}})
	mac.say(Frame{T: TChunk, ID: open.ID, Data: base64.StdEncoding.EncodeToString([]byte("half"))})
	o := wait(t, out)
	waiting := do(b, get(t, context.Background(), "/api/unanswered"))
	mac.request()
	mac.drop()
	select {
	case <-b.Done():
	case <-time.After(time.Second):
		t.Fatal("the link outlived its channel")
	}
	if _, err := io.ReadAll(o.res.Body); !errors.Is(err, ErrClosed) {
		t.Fatalf("the body: %v", err)
	}
	if w := wait(t, waiting); !errors.Is(w.err, ErrClosed) {
		t.Fatalf("the request with no head: %v", w.err)
	}
	var closed *ClosedError
	if !errors.As(b.Err(), &closed) || closed.Reason != "channel closed" {
		t.Fatalf("%v", b.Err())
	}
}

func TestBridgeProbeAndStall(t *testing.T) {
	// Asked, the Mac answers: the link stays.
	b, mac := newLink(t, Timing{Ping: time.Hour, Dead: time.Hour, Check: 60 * time.Millisecond, Stall: time.Hour})
	if !b.Probe("silent after the app came back") || b.Err() != nil {
		t.Fatalf("a Mac that answered: %v", b.Err())
	}
	if rtt, ok := b.SampleRTT(2, 5*time.Millisecond); !ok || rtt < 0 {
		t.Fatal("no round trip sampled")
	}
	// Asked, it says nothing: the link closes with the asker's reason.
	mac.pongs.Store(false)
	if _, ok := b.SampleRTT(1, 0); ok || b.Err() != nil {
		t.Fatalf("a sample must measure, never close: %v", b.Err())
	}
	if b.Probe("silent after the app came back") {
		t.Fatal("a silent Mac passed")
	}
	var closed *ClosedError
	if !errors.As(b.Err(), &closed) || closed.Reason != "silent after the app came back" {
		t.Fatalf("%v", b.Err())
	}

	// A request with no head makes the link ask by itself, long before the heartbeat would.
	b, mac = newLink(t, Timing{Ping: time.Hour, Dead: time.Hour, Check: 40 * time.Millisecond, Stall: 30 * time.Millisecond})
	mac.pongs.Store(false)
	out := do(b, get(t, context.Background(), "/api/key"))
	mac.request()
	if o := wait(t, out); !errors.Is(o.err, ErrClosed) {
		t.Fatalf("%v", o.err)
	}
	if !errors.As(b.Err(), &closed) || closed.Reason != "a request got no answer, nor did a ping" {
		t.Fatalf("%v", b.Err())
	}
	// And with a Mac that is there, a slow answer costs a ping and nothing else.
	b, mac = newLink(t, Timing{Ping: time.Hour, Dead: time.Hour, Check: 40 * time.Millisecond, Stall: 20 * time.Millisecond})
	out = do(b, get(t, context.Background(), "/api/slow"))
	open, _ := mac.request()
	time.Sleep(120 * time.Millisecond)
	mac.answer(open.ID, 200, map[string]string{}, "there")
	if o := wait(t, out); o.err != nil || mac.pings.Load() == 0 || b.Err() != nil {
		t.Fatalf("%v after %d pings, link %v", o.err, mac.pings.Load(), b.Err())
	}
}

func TestBridgeRefusesWhatTheMacWouldDrop(t *testing.T) {
	b, mac := newLink(t, quick)
	req := get(t, context.Background(), "/api/a")
	for i := 0; i < MaxHeaders; i++ {
		req.Header.Set("X-H"+strings.Repeat("a", i+1), "v")
	}
	if _, err := b.Do(req); err == nil {
		t.Fatal("a request with more headers than the Mac reads went out")
	}
	req = get(t, context.Background(), "/api/a?"+strings.Repeat("q", MaxFrameBytes))
	if _, err := b.Do(req); err == nil {
		t.Fatal("a request larger than a frame went out")
	}
	if _, err := b.DoPath(get(t, context.Background(), "/api/a"), "api/a"); err == nil {
		t.Fatal("a path that is not one went out")
	}
	mac.quiet(30 * time.Millisecond)
	// An end with no head is no answer.
	out := do(b, get(t, context.Background(), "/api/a"))
	open, _ := mac.request()
	mac.say(Frame{T: TEnd, ID: open.ID})
	if o := wait(t, out); o.err == nil {
		t.Fatal("an exchange ended with no head read as an answer")
	}
}

func TestClassify(t *testing.T) {
	for via, want := range map[string]Network{
		"192.168.1.20": LAN, "10.0.0.4": LAN, "172.20.1.1": LAN, "127.0.0.1": LAN, "169.254.3.3": LAN,
		"100.101.102.103": Tailnet, "mac.tail1234.ts.net": Tailnet,
		"direct:stun": STUN, "turn:hkg-1": TURN,
		"unknown": Other, "8.8.8.8": Other, "100.128.0.1": Other, "172.32.0.1": Other, "turn:": Other, "": Other,
	} {
		if got := Classify(via); got != want {
			t.Errorf("%q is %s, want %s", via, got, want)
		}
	}
}
