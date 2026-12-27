package app

import (
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// screenWorld is a computer's screen as one way in shows it: 1600 by 1000 points sent as a
// 3200-pixel frame, in a view a phone's width, so a point of the view is 4 of the display.
type screenWorld struct {
	v     *castView
	mac   *sharpMac
	tt    *ui.Tester
	store *Store
	// settle runs what the line asked of the UI thread.
	settle func()
}

const (
	screenViewW = 400
	screenViewH = 250
)

func onEveryScreen(t *testing.T, use string, check func(t *testing.T, w *screenWorld)) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		mac := &sharpMac{Source: sw.s.src, far: sw.kind != sourceOwn}
		sw.s.src = mac
		var slot *castView // the page's own sweep lets a cast go that no card shows
		v := sw.s.openCastAt(&slot, "rr-browser", "", nil)
		t.Cleanup(func() { closeCastAt(&slot) })
		mac.h.OnOpen()
		mac.h.OnMessage(map[string]any{"t": "ready", "w": 1600.0, "h": 1000.0, "revision": 1.0})
		if use != "" {
			mac.h.OnMessage(map[string]any{"t": "status", "state": "live", "use": use, "input": true})
		}
		mac.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": jpegOf(t, 3200, 2000), "meta": map[string]any{"revision": 1.0, "displayScale": 2.0}})
		sw.settle()
		tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(sw.s.Skin, false), "page", screenViewW, screenViewH) }, screenViewW, screenViewH)
		tt.SetPreferences(ui.Preferences{TextScale: 1, AnyPointer: ui.PointerCoarse})
		check(t, &screenWorld{v: v, mac: mac, tt: tt, store: sw.s, settle: sw.settle})
	})
}

// did is the input that reached the machine since the last look, by kind.
func (w *screenWorld) did() (kinds []string, msgs []map[string]any) {
	w.mac.mu.Lock()
	defer w.mac.mu.Unlock()
	for _, m := range w.mac.sent {
		kind, _ := m["t"].(string)
		if slices.Contains([]string{"wheel", "touchstart", "touchmove", "touchend", "touchcancel", "down", "move", "up", "tap"}, kind) {
			kinds, msgs = append(kinds, kind), append(msgs, m)
		}
	}
	w.mac.sent = nil
	return kinds, msgs
}

// wheeled is the sum of the wheels in msgs.
func wheeled(msgs []map[string]any) (dx, dy float64) {
	for _, m := range msgs {
		if m["t"] == "wheel" {
			dx, dy = dx+m["dx"].(float64), dy+m["dy"].(float64)
		}
	}
	return dx, dy
}

// Two fingers on a computer's screen turn its wheel: the content goes with them, at the point
// between them, and nothing is pressed or dragged.
func TestTwoFingersScrollAComputersScreen(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		w.tt.TouchDown(1, 150, 150)
		w.tt.TouchMove(1, 150, 146) // a finger is never still while the other lands
		w.tt.TouchDown(2, 250, 154)
		for i := 1; i <= 10; i++ {
			w.tt.Advance(16 * time.Millisecond)
			w.tt.TouchMove(1, 150, 146-float32(i)*3)
			w.tt.TouchMove(2, 250, 154-float32(i)*3)
		}
		w.tt.Advance(time.Second) // at rest before the lift: no flick
		w.tt.TouchUp(1, 150, 116)
		w.tt.TouchUp(2, 250, 124)
		w.tt.Advance(time.Second)
		kinds, msgs := w.did()
		if got := slices.Compact(slices.Clone(kinds)); !slices.Equal(got, []string{"touchstart", "wheel", "touchend"}) {
			t.Fatalf("sent %v", kinds)
		}
		if second, _ := msgs[1]["points"].([]any); len(second) != 2 {
			t.Fatalf("the second finger did not withdraw the first one's press: %v", msgs[1])
		}
		// 30 points up the view are 120 of the display, down the page.
		if dx, dy := wheeled(msgs); dx != 0 || dy != 120 {
			t.Errorf("scrolled %v, %v, want 0, 120", dx, dy)
		}
		for _, m := range msgs {
			if m["t"] == "wheel" && (m["x"] != 1600.0 || m["y"] != 1200.0) {
				t.Fatalf("the wheel turns at %v, %v, want where the fingers landed", m["x"], m["y"])
			}
		}
	})
}

// Let go as they move, the fingers leave the content going: slower and slower, and a finger stops it.
func TestAFlickGoesOnAndAFingerStopsIt(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		flick := func() {
			w.tt.TouchDown(1, 150, 200)
			w.tt.TouchDown(2, 250, 200)
			for i := 1; i <= 6; i++ {
				w.tt.Advance(16 * time.Millisecond)
				w.tt.TouchMove(1, 150, 200-float32(i)*10)
				w.tt.TouchMove(2, 250, 200-float32(i)*10)
			}
			w.tt.TouchUp(1, 150, 140)
			w.tt.TouchUp(2, 250, 140)
			w.did()
		}
		flick()
		var steps []float64
		for i := 0; i < 5; i++ {
			w.tt.Advance(100 * time.Millisecond)
			_, msgs := w.did()
			_, dy := wheeled(msgs)
			steps = append(steps, dy)
		}
		for i, dy := range steps {
			if dy <= 0 || i > 0 && dy >= steps[i-1] {
				t.Fatalf("after the lift it went %v each tenth of a second", steps)
			}
		}
		w.tt.Advance(2 * time.Second)
		w.did()
		w.tt.Advance(time.Second)
		if kinds, _ := w.did(); len(kinds) != 0 {
			t.Fatalf("it never stops: %v", kinds)
		}
		flick()
		w.tt.TouchDown(3, 100, 100)
		w.did()
		w.tt.Advance(300 * time.Millisecond)
		if kinds, _ := w.did(); len(kinds) != 0 {
			t.Fatalf("a finger on it did not stop it: %v", kinds)
		}
	})
}

// One finger is the machine's pointer: a tap where it landed however it trembled, a drag once it left that.
func TestOneFingerTapsOrDragsAComputersScreen(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		w.tt.TouchDown(1, 100, 100)
		w.tt.TouchMove(1, 106, 103)
		w.tt.TouchUp(1, 106, 103)
		w.tt.Frame()
		if kinds, _ := w.did(); !slices.Equal(kinds, []string{"touchstart", "touchend"}) {
			t.Fatalf("a tap sent %v", kinds)
		}
		w.tt.TouchDown(2, 100, 100)
		w.tt.TouchMove(2, 130, 100)
		w.tt.TouchMove(2, 105, 100) // back where it began: still the drag
		w.tt.TouchUp(2, 105, 100)
		w.tt.Frame()
		if kinds, _ := w.did(); !slices.Equal(kinds, []string{"touchstart", "touchmove", "touchmove", "touchend"}) {
			t.Fatalf("a drag sent %v", kinds)
		}
	})
}

// A web page and a phone's own screen take two fingers as two fingers.
func TestTwoFingersElsewhereAreTouches(t *testing.T) {
	for _, use := range []string{"", "phone"} {
		onEveryScreen(t, use, func(t *testing.T, w *screenWorld) {
			w.tt.TouchDown(1, 150, 150)
			w.tt.TouchDown(2, 250, 150)
			w.tt.TouchMove(1, 150, 120)
			w.tt.TouchMove(2, 250, 120)
			w.tt.TouchUp(1, 150, 120)
			w.tt.TouchUp(2, 250, 120)
			w.tt.Advance(300 * time.Millisecond)
			kinds, _ := w.did()
			if slices.Contains(kinds, "wheel") || !slices.Contains(kinds, "touchmove") {
				t.Fatalf("sent %v", kinds)
			}
		})
	}
}
