package shell

import (
	"sync"
	"testing"
	"time"
)

type fakeStream struct {
	mu      sync.Mutex
	seq     uint64
	stopped bool
	fail    error
	asks    []StreamRequest
}

func (f *fakeStream) Frame(req StreamRequest) (StreamFrame, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asks = append(f.asks, req)
	if f.fail != nil {
		return StreamFrame{}, f.fail
	}
	if req.Since == f.seq {
		return StreamFrame{Same: true, Seq: f.seq}, nil
	}
	return StreamFrame{JPEG: []byte{0xff, 0xd8, byte(f.seq)}, Seq: f.seq, Width: 2560, Height: 1654}, nil
}

func (f *fakeStream) Stop() {
	f.mu.Lock()
	f.stopped = true
	f.mu.Unlock()
}

func (f *fakeStream) isStopped() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stopped
}

func streamAsk(t *testing.T, b *Bridge, x float64, since float64) (map[string]any, error) {
	t.Helper()
	out, err := b.Ask("$shell:stream", []any{map[string]any{"op": "frame", "rect": map[string]any{"x": x, "y": 0.0, "width": 1728.0, "height": 1117.0}, "maxSide": 2560.0, "quality": 90.0, "since": since}})
	if err != nil {
		return nil, err
	}
	return out.(map[string]any), nil
}

// The desk card asks for the newest frame of its region: a JPEG when there is
// one it has not seen, "same" when there is not, one stream per region, and
// the region nobody asks for stops by itself.
func TestStreamAnswersTheNewestFrameAndStopsWhenIdle(t *testing.T) {
	b, _, _ := bridge()
	b.streams.idleAfter = 60 * time.Millisecond
	var opened []*fakeStream
	b.openStream = func(req StreamRequest) (screenStream, error) {
		f := &fakeStream{seq: 1}
		opened = append(opened, f)
		return f, nil
	}
	out, err := streamAsk(t, b, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if out["seq"] != uint64(1) || out["width"] != 2560 || len(out["jpeg"].([]byte)) == 0 {
		t.Fatalf("first frame = %v", out)
	}
	if out, _ = streamAsk(t, b, 0, 1); out["same"] != true {
		t.Fatalf("nothing new = %v", out)
	}
	if req := opened[0].asks[0]; req.Quality != 90 || req.MaxSide != 2560 || req.Rect.W != 1728 {
		t.Fatalf("asked %+v", req)
	}
	// Another region is another stream; the same one is not.
	streamAsk(t, b, 1728, 0)
	streamAsk(t, b, 0, 0)
	if len(opened) != 2 || b.streams.running() != 2 {
		t.Fatalf("%d opened, %d running; want 2, 2", len(opened), b.streams.running())
	}
	// Kept alive while asked for: the first region is asked again, the second is not.
	for i := 0; i < 6; i++ {
		time.Sleep(20 * time.Millisecond)
		streamAsk(t, b, 0, 1)
	}
	if opened[0].isStopped() || !opened[1].isStopped() {
		t.Fatalf("stopped: asked-for %v (want false), idle %v (want true)", opened[0].isStopped(), opened[1].isStopped())
	}
	deadline := time.Now().Add(2 * time.Second)
	for !opened[0].isStopped() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !opened[0].isStopped() || b.streams.running() != 0 {
		t.Fatal("a stream nobody asks for kept running")
	}
}

// Whatever the stream cannot do it says as stream-unavailable (the daemon
// goes back to screencapture), and the failed stream is ended at once.
func TestStreamUnavailableEndsTheStream(t *testing.T) {
	b, _, _ := bridge()
	f := &fakeStream{seq: 1}
	b.openStream = func(StreamRequest) (screenStream, error) { return f, nil }
	if _, err := streamAsk(t, b, 0, 0); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	f.fail = unavailable("the screen is locked")
	f.mu.Unlock()
	_, err := streamAsk(t, b, 0, 1)
	if !isUnavailable(err) {
		t.Fatalf("err = %v, want stream-unavailable", err)
	}
	if !f.isStopped() || b.streams.running() != 0 {
		t.Fatal("a failed stream was kept")
	}
	b.openStream = func(StreamRequest) (screenStream, error) { return nil, unavailable("no Screen Recording grant") }
	if _, err := streamAsk(t, b, 0, 0); !isUnavailable(err) {
		t.Fatalf("open failure = %v", err)
	}
	if b.streams.running() != 0 {
		t.Fatal("a stream that never opened is counted")
	}
	if _, err := b.Ask("$shell:stream", []any{map[string]any{"op": "frame", "rect": map[string]any{"width": 0.0}}}); err == nil || isUnavailable(err) {
		t.Fatalf("no area = %v", err)
	}
}

func TestStreamRegionsAreCapped(t *testing.T) {
	b, _, _ := bridge()
	b.openStream = func(StreamRequest) (screenStream, error) { return &fakeStream{seq: 1}, nil }
	for i := 0; i < streamMax; i++ {
		if _, err := streamAsk(t, b, float64(i*100), 0); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := streamAsk(t, b, 9999, 0); !isUnavailable(err) {
		t.Fatalf("past the cap = %v", err)
	}
	b.Ask("$shell:stream", []any{map[string]any{"op": "stop"}})
	if b.streams.running() != 0 {
		t.Fatal("stop left streams")
	}
}

func TestFitSize(t *testing.T) {
	for _, c := range []struct {
		w, h, scale float64
		max         int
		ww, wh      int
	}{
		{1728, 1117, 2, 2560, 2560, 1654}, // a 16" Retina display, fitted
		{1728, 1117, 2, 4096, 3456, 2234}, // its own pixels
		{801, 601, 1, 1920, 800, 600},     // even
		{1, 1, 1, 1920, 2, 2},
	} {
		if w, h := fitSize(c.w, c.h, c.scale, c.max); w != c.ww || h != c.wh {
			t.Errorf("fitSize(%v,%v,%v,%d) = %dx%d, want %dx%d", c.w, c.h, c.scale, c.max, w, h, c.ww, c.wh)
		}
	}
}

// Asking nobody: where this process may not stream (no grant, locked, no
// ScreenCaptureKit), the platform's own stream says so as stream-unavailable
// and never raises the system's question.
func TestPlatformStreamRefusesInWords(t *testing.T) {
	if streamPossible() {
		t.Skip("this process may stream: covered by COOKREW_SCK_LIVE")
	}
	_, err := openScreenStream(StreamRequest{Rect: Rect{W: 100, H: 100}, MaxSide: 1920, Quality: 70})
	if !isUnavailable(err) {
		t.Fatalf("err = %v, want stream-unavailable", err)
	}
}
