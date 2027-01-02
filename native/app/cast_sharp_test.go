package app

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// sharpMac is a way in's own source with a cast the test plays the Mac of: a machine reached from
// another has it over the network (Remote), this Mac's own window does not.
type sharpMac struct {
	source.Source
	far  bool
	mu   sync.Mutex
	h    source.CastHandlers
	sent []map[string]any
}

type sharpLine struct{ m *sharpMac }

func (l sharpLine) Remote() bool { return l.m.far }
func (l sharpLine) Close()       {}
func (l sharpLine) Send(msg map[string]any) {
	l.m.mu.Lock()
	defer l.m.mu.Unlock()
	l.m.sent = append(l.m.sent, msg)
}

func (m *sharpMac) OpenCast(_ string, h source.CastHandlers) source.CastLine {
	m.h = h
	return sharpLine{m}
}
func (*sharpMac) BrowserStill(context.Context, string) ([]byte, error) {
	return nil, errors.New("no still")
}

// scales is the scale of each offer so far, 1 for one that says none.
func (m *sharpMac) scales() []float64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []float64
	for _, msg := range m.sent {
		if msg["t"] == "viewport-offer" {
			scale, ok := msg["scale"].(float64)
			if !ok {
				scale = 1
			}
			out = append(out, scale)
		}
	}
	return out
}

func jpegOf(t *testing.T, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, w, h)), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// A page watched from afar is asked for at the window's own sharpness, held to what the Mac last
// allowed this line, and asked again when that changes; this Mac's own window asks for none. Until
// the Mac has said what it allows, the view asks for its window's own, which the Mac holds as it
// arrives: asked at 1 until then, a page the same phone had left sharp changed size twice as each
// view of it opened.
func TestAPageIsAskedForAtTheScreensSharpness(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		mac := &sharpMac{Source: s.src, far: sw.kind != sourceOwn}
		s.src = mac
		var slot *castView // the page's own sweep lets a cast go that no card shows
		v := s.openCastAt(&slot, "rr-browser", "", nil)
		t.Cleanup(func() { closeCastAt(&slot) })
		tt := ui.NewTester(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 400, 300) }, 400, 300)
		draw := func(pixels float32) {
			tt.SetScale(pixels)
			tt.Image()
		}
		mac.h.OnOpen()
		sw.settle()
		draw(3)
		ready := func(most float64) {
			mac.h.OnMessage(map[string]any{"t": "ready", "w": 400.0, "h": 320.0, "revision": 1.0, "scaleMax": most})
			sw.settle()
		}
		video := func(most float64) {
			mac.h.OnMessage(map[string]any{"t": "video", "codec": nil, "scaleMax": most})
			sw.settle()
		}
		own := 3.0
		if !mac.far {
			own = 1
		}
		if got := mac.scales(); len(got) == 0 || got[len(got)-1] != own {
			t.Fatalf("not told yet on a 3x screen, asked %v, want %v last", got, own)
		}
		ready(1) // a JPEG viewer on the relay
		if got := mac.scales(); got[len(got)-1] != 1 {
			t.Fatalf("allowed 1, asked %v", got)
		}
		before := len(mac.scales())
		video(2)
		want := []float64{2}
		if !mac.far {
			want = nil
		}
		if got := mac.scales()[before:]; !slices.Equal(got, want) {
			t.Fatalf("allowed 2 on a 3x screen, asked %v, want %v", got, want)
		}
		if !mac.far {
			return
		}
		draw(3)
		draw(3)
		if got := mac.scales()[before:]; len(got) != 1 {
			t.Fatalf("drawn again, asked again: %v", got)
		}
		draw(1.5) // the window moved to another screen
		video(1)  // back to JPEG
		if got := mac.scales()[before:]; !slices.Equal(got, []float64{2, 1.5, 1}) {
			t.Fatalf("asked %v, want 2, then 1.5, then 1", got)
		}
		if r := v.meter; r.dpr != 1.5 || r.scale != 1 {
			t.Errorf("the report says %v pixels to a point, scale %v", r.dpr, r.scale)
		}
	})
}

// A view that asked for its window's own before it was told is allowed less by a page already at its
// size: it asks again at what it is allowed, so what it says it asked is what the page has.
func TestAViewAllowedLessThanItAskedAsksAgain(t *testing.T) {
	s, _ := nativeStore(t, "https://docs.example/start", nil)
	mac := &sharpMac{Source: s.src, far: true}
	s.src = mac
	var slot *castView
	v := s.openCastAt(&slot, "c1", "", nil)
	t.Cleanup(func() { closeCastAt(&slot) })
	tt := ui.NewTester(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 400, 340) }, 400, 340)
	tt.SetScale(3)
	tt.Image() // drawn before its line is open, as across any network
	mac.h.OnOpen()
	if got := mac.scales(); !slices.Equal(got, []float64{3}) {
		t.Fatalf("as its line opened it asked %v, want its window's own, once", got)
	}
	mac.h.OnMessage(map[string]any{"t": "ready", "w": 400.0, "h": 340.0, "revision": 1.0, "scaleMax": 1.0})
	tt.Image()
	if got := mac.scales(); !slices.Equal(got, []float64{3, 1}) {
		t.Fatalf("allowed 1 by a page at its size, asked %v, want 3 then 1", got)
	}
	// A Mac that says nothing of it allows 1, as it always did.
	mac.h.OnMessage(map[string]any{"t": "video", "codec": nil, "scaleMax": 2.0})
	mac.h.OnMessage(map[string]any{"t": "ready", "w": 400.0, "h": 340.0, "revision": 1.0})
	tt.Image()
	if got := mac.scales(); got[len(got)-1] != 1 {
		t.Fatalf("a Mac that says no scale was asked %v", got)
	}
}

// A view says how large and how sharp it shows the page as its line dials: the machine makes the first
// picture for it, where the same offer on the open line comes a round trip later. It is said once the
// view's size has stood a moment, which the dial waits for: a view never drawn lets the dial go without
// it, and one still being laid out says the size it comes to rest at, never one it passed through.
func TestAViewSaysItsSizeAsItsLineDials(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		mac := &sharpMac{Source: s.src, far: sw.kind != sourceOwn}
		s.src = mac
		var slot *castView
		v := s.openCastAt(&slot, "rr-browser", "", nil)
		t.Cleanup(func() { closeCastAt(&slot) })
		if mac.h.Ask == nil {
			t.Fatal("the view gives its line nothing to ask")
		}
		// The fake Mac asks when the test does, so the view's wait is the test's to set (castPaceFor).
		v.pace.sizeWait = 40 * time.Millisecond
		began := time.Now()
		if got := mac.h.Ask(context.Background()); got != (source.CastAsk{}) || time.Since(began) < v.pace.sizeWait {
			t.Fatalf("never drawn: says %+v after %v", got, time.Since(began))
		}
		v.pace.sizeWait = time.Minute
		said := make(chan source.CastAsk, 1)
		go func() { said <- mac.h.Ask(context.Background()) }()
		// A tester draws once at 1 pixel to a point as it is made: the view is first shown on the 3x screen.
		shown, tall := false, float32(340)
		tt := ui.NewTester(func(c *ui.Context) {
			if shown {
				v.pageView(c, InkOf(s.Skin, false), "page", 400, tall)
			}
		}, 400, 400)
		tt.SetScale(3)
		shown = true
		look := func() {
			tt.Frame()
			tt.Image()
		}
		look()
		// Its sheet is still opening: the size of a moment ago is not said.
		tt.Advance(castSizeStood / 2)
		tall = 400
		look()
		tt.Advance(castSizeStood / 2)
		look()
		select {
		case got := <-said:
			t.Fatalf("still being laid out, it says %+v", got)
		case <-time.After(20 * time.Millisecond):
		}
		tt.Advance(castSizeStood)
		look()
		want := source.CastAsk{W: 400, H: 400, Scale: 3}
		if !mac.far {
			want.Scale = 0 // this Mac's own window asks none
		}
		select {
		case got := <-said:
			if got != want {
				t.Fatalf("at rest on a 3x screen: says %+v, want %+v", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the dial waits on after the view's size stood")
		}
		// What it says is what its first offer says.
		mac.h.OnOpen()
		sw.settle()
		if got := mac.scales(); len(got) != 1 || got[0] != max(1, want.Scale) {
			t.Fatalf("its first offer asks %v, its dial said %v", got, want.Scale)
		}
	})
}

// Input is aimed in the frame's own pixels, however many of them a page point has.
func TestAPressIsAimedOnASharpFrame(t *testing.T) {
	for _, scale := range []int{1, 2, 3} {
		s, _ := nativeStore(t, "https://docs.example/start", nil)
		mac := &sharpMac{Source: s.src, far: true}
		s.src = mac
		v := s.openCast("c1", "", nil)
		mac.h.OnOpen()
		mac.h.OnMessage(map[string]any{"t": "ready", "w": 400.0, "h": 320.0, "revision": 1.0})
		mac.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": jpegOf(t, 400*scale, 320*scale), "revision": 1.0})
		tt := ui.NewTester(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 400, 320) }, 400, 320)
		tt.ClickAt(100, 80)
		var down map[string]any
		for _, m := range mac.sent {
			if m["t"] == "down" || m["t"] == "touchstart" {
				down = m
			}
		}
		if down == nil || down["x"] != float64(100*scale) || down["y"] != float64(80*scale) {
			t.Errorf("at %dx a press at 100,80 went as %v", scale, down)
		}
		s.closeCast()
	}
}
