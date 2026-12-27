package app

import (
	"fmt"
	"image"
	"image/draw"
	"math"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// changed is the middle of what differs between two pictures of the view, and how far it reaches from it.
func changed(a, b *image.RGBA) (x, y, reach float64) {
	r := image.Rectangle{Min: image.Pt(1<<30, 1<<30)}
	for py := a.Rect.Min.Y; py < a.Rect.Max.Y; py++ {
		for px := a.Rect.Min.X; px < a.Rect.Max.X; px++ {
			if a.RGBAAt(px, py) != b.RGBAAt(px, py) {
				r.Min.X, r.Min.Y = min(r.Min.X, px), min(r.Min.Y, py)
				r.Max.X, r.Max.Y = max(r.Max.X, px+1), max(r.Max.Y, py+1)
			}
		}
	}
	if r.Max == (image.Point{}) {
		return 0, 0, 0
	}
	return float64(r.Min.X+r.Max.X) / 2, float64(r.Min.Y+r.Max.Y) / 2, float64(max(r.Dx(), r.Dy())) / 2
}

func shotOf(tt *ui.Tester) *image.RGBA {
	img := tt.Image()
	out := image.NewRGBA(img.Rect)
	draw.Draw(out, img.Rect, img, img.Rect.Min, draw.Src)
	return out
}

func (w *screenWorld) tap(x, y float32) {
	w.tt.TouchDown(1, x, y)
	w.tt.TouchUp(1, x, y)
	w.tt.Frame()
}

// On a computer's screen a finger's tap is seen where it fell, before the machine has answered,
// and is gone in a third of a second; brought nearer, too. The machine is told what it was told.
func TestATapIsSeenWhereItFell(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		before := shotOf(w.tt)
		w.tap(120, 80)
		w.tt.Advance(100 * time.Millisecond)
		x, y, reach := changed(before, shotOf(w.tt))
		if math.Abs(x-120) > 1.5 || math.Abs(y-80) > 1.5 || reach < ringFrom/2 || reach > ringTo/2+3 {
			t.Fatalf("a tap at 120, 80 shows at %v, %v, %v around", x, y, reach)
		}
		if kinds, _ := w.did(); !slices.Equal(kinds, []string{"touchstart", "touchend"}) {
			t.Fatalf("the machine was told %v", kinds)
		}
		// A frame of another size while it stands: it stays where the finger was.
		w.mac.h.OnMessage(map[string]any{"t": "frame", "seq": 2.0, "jpeg": jpegOf(t, 1600, 1000), "meta": map[string]any{"revision": 1.0, "displayScale": 1.0}})
		w.settle()
		w.tt.Frame()
		if x, y, _ := changed(before, shotOf(w.tt)); math.Abs(x-120) > 1.5 || math.Abs(y-80) > 1.5 {
			t.Fatalf("on a smaller frame it stands at %v, %v", x, y)
		}
		w.tt.Advance(ringFor)
		if _, _, reach := changed(before, shotOf(w.tt)); reach != 0 {
			t.Fatal("the ring stays")
		}

		w.pinch(200, 125, 60, 160)
		w.tt.Advance(time.Second)
		near := shotOf(w.tt)
		w.tap(300, 60)
		w.tt.Advance(50 * time.Millisecond)
		if x, y, _ := changed(near, shotOf(w.tt)); math.Abs(x-300) > 1.5 || math.Abs(y-60) > 1.5 {
			t.Fatalf("brought nearer, a tap at 300, 60 shows at %v, %v", x, y)
		}

		// Under Reduce Motion it stands, as large all along, and is gone.
		w.tt.Advance(time.Second)
		w.tt.SetPreferences(ui.Preferences{TextScale: 1, AnyPointer: ui.PointerCoarse, ReduceMotion: true})
		w.tt.Frame()
		still := shotOf(w.tt)
		w.tap(300, 60)
		first := shotOf(w.tt)
		w.tt.Advance(200 * time.Millisecond)
		if _, _, moved := changed(first, shotOf(w.tt)); moved != 0 {
			t.Fatal("it moves under Reduce Motion")
		}
		if _, _, reach := changed(still, first); reach == 0 {
			t.Fatal("nothing is seen under Reduce Motion")
		}
		w.tt.Advance(200 * time.Millisecond)
		if _, _, reach := changed(still, shotOf(w.tt)); reach != 0 {
			t.Fatal("it stays under Reduce Motion")
		}
	})
}

// What is no tap told to a computer has no ring: a page's and a phone's (the owner's rule), a
// drag, two fingers, a finger held still, a mouse's click, a screen that takes no input or is away.
func TestWhatIsNoTapHasNoRing(t *testing.T) {
	for _, use := range []string{"", "phone"} {
		onEveryScreen(t, use, func(t *testing.T, w *screenWorld) {
			w.tap(120, 80)
			if !w.v.ring.at.IsZero() {
				t.Fatalf("a tap on a %q has a ring", use)
			}
			if kinds, _ := w.did(); !slices.Contains(kinds, "touchstart") {
				t.Fatalf("the tap never reached it: %v", kinds)
			}
		})
	}
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		none := func(what string) {
			t.Helper()
			w.tt.Frame()
			if !w.v.ring.at.IsZero() {
				t.Errorf("%s has a ring", what)
				w.v.ring = tapRing{}
			}
			w.tt.Advance(time.Second)
		}
		w.tt.TouchDown(1, 100, 100)
		w.tt.TouchMove(1, 180, 100)
		w.tt.TouchUp(1, 180, 100)
		none("a drag")
		w.pinch(200, 125, 60, 160)
		none("a pinch")
		w.tt.TouchDown(1, 100, 100)
		w.tt.FingerDown(100, 100)
		w.tt.Advance(time.Second)
		w.tt.TouchUp(1, 100, 100)
		w.tt.FingerUp(100, 100)
		none("a finger held still")
		w.tt.UsePointer(ui.PointerMouse, 0)
		w.tt.ClickAt(100, 100)
		none("a mouse's click")
		w.v.device.Input = false
		w.tap(100, 100)
		none("a tap on a screen that is view only")
		w.v.device.Input, w.v.resuming = true, true
		w.tap(100, 100)
		none("a tap while the line is away")
	})
}

// The ring for the eyes (COOKREW_MARK_SHOTS=<folder>): as it goes, on a light window and a dark one.
func TestTheRingsPictures(t *testing.T) {
	if os.Getenv("COOKREW_MARK_SHOTS") == "" {
		t.Skip("COOKREW_MARK_SHOTS=<folder> to draw them")
	}
	for _, dark := range []bool{false, true} {
		for _, reduced := range []bool{false, true} {
			s, _ := nativeStore(t, "https://docs.example/start", nil)
			mac := &sharpMac{Source: s.src, far: true}
			s.src = mac
			v := s.openCast("c1", "", nil)
			mac.h.OnOpen()
			mac.h.OnMessage(map[string]any{"t": "ready", "w": 368.0, "h": 320.0, "revision": 1.0})
			mac.h.OnMessage(map[string]any{"t": "status", "state": "live", "use": "computer", "input": true})
			mac.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "w": 368.0, "h": 320.0, "$picture": markPage(368, 320, dark), "revision": 1.0})
			tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(s.Skin, false), "page", 368, 320) }, 368, 320)
			tt.SetPreferences(ui.Preferences{TextScale: 1, AnyPointer: ui.PointerCoarse, ReduceMotion: reduced})
			tt.TouchDown(1, 150, 80)
			tt.TouchUp(1, 150, 80)
			tt.Frame()
			look := map[bool]string{false: "light", true: "dark"}[dark] + map[bool]string{true: "-still"}[reduced]
			for i, step := range []time.Duration{16, 84, 100, 80} {
				tt.Advance(step * time.Millisecond)
				markShot(t, tt, fmt.Sprintf("ring-%s-%d", look, i))
			}
			s.closeCast()
		}
	}
}
