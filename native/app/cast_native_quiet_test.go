package app

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// castCookieSource is the desktop's source with a cast: it keeps the line's
// handlers, so a test plays the Mac's messages, and what was sent back.
type castCookieSource struct {
	*cookieSource
	mu   sync.Mutex
	h    source.CastHandlers
	sent []map[string]any
}

func (s *castCookieSource) OpenCast(_ string, h source.CastHandlers) source.CastLine {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.h = h
	return s
}

func (*castCookieSource) BrowserStill(context.Context, string) ([]byte, error) {
	return nil, errors.New("no still")
}

func (s *castCookieSource) Send(m map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sent = append(s.sent, m)
}

func (*castCookieSource) Close() {}

func (s *castCookieSource) acks() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, m := range s.sent {
		if m["t"] == "painted" {
			n++
		}
	}
	return n
}

// Perf 12-10: the Agents page burnt 90–135% of a core at rest. Its pinned browser
// shows in the Mac's web view, and the cast under it kept sending frames: each was
// decoded and went through s.update, which builds the whole view again. While the
// web view draws the page, frames (and "same") are acked off the UI thread and
// build nothing; once it no longer does, the newest frame passed over is shown.
func TestCastFramesUnderTheWebViewBuildNothing(t *testing.T) {
	native := &fakeNative{ready: true}
	s, _ := nativeStore(t, "https://docs.example/start", native)
	src := &castCookieSource{cookieSource: s.src.(*cookieSource)}
	s.src = src
	// As in the app, an update runs between frames, on the goroutine that draws them, never on
	// the one that decoded the picture.
	var mu sync.Mutex
	updates := 0
	var waiting []func()
	s.update = func(fn func()) {
		mu.Lock()
		defer mu.Unlock()
		updates++
		waiting = append(waiting, fn)
	}
	built := func() int { mu.Lock(); defer mu.Unlock(); return updates }
	run := func() {
		mu.Lock()
		now := waiting
		waiting = nil
		mu.Unlock()
		for _, fn := range now {
			fn()
		}
	}
	v := s.openCast("c1", "", nil)
	k := InkOf(s.Skin, false)
	draw := func() { ui.Render(func(c *ui.Context) { v.pageView(c, k, "page", 600, 400) }, 600, 400, 1) }
	draw()
	if len(native.shown) == 0 {
		t.Fatal("the page is not in the web view")
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, 64, 48)), nil); err != nil {
		t.Fatal(err)
	}
	before := built()
	for seq := 1; seq <= 30; seq++ {
		src.h.OnMessage(map[string]any{"t": "frame", "seq": float64(seq), "jpeg": b.Bytes(), "revision": 1.0})
		src.h.OnMessage(map[string]any{"t": "same", "seq": float64(seq)})
	}
	if n := built() - before; n != 0 {
		t.Fatalf("frames under the web view built the view %d times", n)
	}
	if got := src.acks(); got != 60 {
		t.Fatalf("the cast is paced by its acks: %d of 60", got)
	}
	if v.frame != nil {
		t.Fatal("a frame under the web view was decoded")
	}
	// The card goes to a page the web view does not show (chrome://): the page
	// leaves the web view for the cast (nativeFor), and the last frame passed over shows.
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].ID == "c1" {
			s.Workspace.Nodes[i].URL = "chrome://settings"
		}
	}
	draw()
	deadline := time.Now().Add(testSlow * 2 * time.Second)
	for built() == before && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	run()
	if v.frame == nil || v.seq != 30 {
		t.Fatalf("the newest frame was not taken once the cast shows: seq %d", v.seq)
	}
}
