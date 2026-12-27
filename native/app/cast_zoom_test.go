package app

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"
	"math"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// framed is a view point as a pixel of the frame, through the zoom.
func (z castZoom) framed(s castStand, x, y float32) (float64, float64) {
	fx, fy, fw, fh := z.place(s.w, s.h, s.pw, s.ph)
	return framePoint(float64(x), float64(y), float64(fx), float64(fy), float64(fw), float64(fh), float64(s.pw), float64(s.ph))
}

func nearTo(a, b, by float64) bool { return math.Abs(a-b) <= by }

// The spaces, at the corners: a landscape display in a phone held upright and on its side.
func TestAPointIsAimedThroughTheZoom(t *testing.T) {
	for _, s := range []castStand{{400, 700, 3200, 2000}, {800, 360, 3200, 2000}, {400, 250, 3200, 2000}} {
		whole := castZoom{}
		if x, y := whole.framed(s, s.w/2, s.h/2); !nearTo(x, 1600, .5) || !nearTo(y, 1000, .5) {
			t.Fatalf("%v: the middle is %v, %v of the frame", s, x, y)
		}
		// The pinch keeps what is between the fingers between them.
		x, y, fw, fh := whole.place(s.w, s.h, s.pw, s.ph)
		at := spot{float64(s.w/2) + 30, float64(s.h/2) - 20}
		wantX, wantY := whole.framed(s, float32(at.x), float32(at.y))
		if px, py := whole.pinched(s, at, at, 4).framed(s, float32(at.x), float32(at.y)); !nearTo(px, wantX, 1) || !nearTo(py, wantY, 1) {
			t.Errorf("%v at 4x: the finger is on %v, %v of the frame, it was on %v, %v", s, px, py, wantX, wantY)
		}
		// Brought nearer about a corner, the frame's corner is in the view's: no gap, and no pixel lost.
		for _, corner := range [][2]float32{{0, 0}, {1, 0}, {0, 1}, {1, 1}} {
			at := spot{float64(x + fw*corner[0]), float64(y + fh*corner[1])}
			z := whole.pinched(s, at, at, 4)
			if px, py := z.framed(s, s.w*corner[0], s.h*corner[1]); !nearTo(px, float64(3200*corner[0]), 1) || !nearTo(py, float64(2000*corner[1]), 1) {
				t.Errorf("%v at 4x about corner %v: the view's corner is on %v, %v of the frame", s, corner, px, py)
			}
		}
		// Within its bounds, and back.
		mid := spot{float64(s.w / 2), float64(s.h / 2)}
		if z := whole.pinched(s, mid, mid, 9); z.k != zoomMost {
			t.Errorf("nearer than it goes: %v", z.k)
		}
		if z := whole.pinched(s, mid, mid, 2).pinched(s, mid, mid, .1); z.on() {
			t.Errorf("smaller than the whole picture: %v", z.k)
		}
	}
}

// A slide moves the picture as far as its edge, and says what is left.
func TestASlideStopsAtTheEdge(t *testing.T) {
	s := castStand{400, 250, 3200, 2000}
	mid := spot{200, 125}
	z := castZoom{}.pinched(s, mid, mid, 2) // 800 by 500, 200 and 125 to each side
	z, left := z.slid(s, spot{-150, 0})
	if !nearTo(left.x, 0, .01) || left.y != 0 {
		t.Fatalf("inside its edges it left %v", left)
	}
	if _, left = z.slid(s, spot{-80, -10}); !nearTo(left.x, -30, .01) || !nearTo(left.y, 0, .01) {
		t.Fatalf("at its edge it left %v, want 30 of the 80", left)
	}
	if _, left = (castZoom{}).slid(s, spot{5, 7}); left != (spot{5, 7}) {
		t.Fatalf("the whole picture kept %v", left)
	}
}

// pinch puts two fingers down about x, y and brings them from apart to `to` between them.
func (w *screenWorld) pinch(x, y, apart, to float32) {
	w.tt.TouchDown(11, x-apart/2, y)
	w.tt.TouchDown(12, x+apart/2, y)
	for i := float32(1); i <= 20; i++ {
		w.tt.Advance(16 * time.Millisecond)
		d := (apart + (to-apart)*i/20) / 2
		w.tt.TouchMove(11, x-d, y)
		w.tt.TouchMove(12, x+d, y)
	}
	w.tt.TouchUp(11, x-to/2, y)
	w.tt.TouchUp(12, x+to/2, y)
	w.tt.Frame()
}

// On every way in: a pinch brings the picture nearer and tells the machine nothing but that the
// touch is withdrawn, a tap lands on the pixel under the finger, two fingers slide the picture and
// only from its edge on turn the wheel, and Fit is there while it is nearer and brings it back.
func TestAPinchBringsAComputersScreenNearer(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		if _, ok := w.tt.Find("Show the whole screen"); ok {
			t.Fatal("Fit is offered over the whole screen")
		}
		w.pinch(300, 60, 60, 160)
		kinds, _ := w.did()
		for _, kind := range kinds {
			if kind != "touchstart" && kind != "touchend" {
				t.Fatalf("a pinch sent %v", kinds)
			}
		}
		k := w.v.zoom.k
		if k < 2 || k > 2.7 {
			t.Fatalf("fingers from 60 to 160 apart brought it to %v", k)
		}
		tap := func(x, y float32) (float64, float64) {
			w.tt.Advance(time.Second)
			w.tt.TouchDown(1, x, y)
			w.tt.TouchUp(1, x, y)
			w.tt.Frame()
			kinds, msgs := w.did()
			if len(kinds) != 2 {
				t.Fatalf("a tap sent %v", kinds)
			}
			return msgs[0]["x"].(float64), msgs[0]["y"].(float64)
		}
		// Between the fingers is the pixel that was there at 1x: (300, 60) of 400 by 250 is (2400, 480).
		if x, y := tap(300, 60); !nearTo(x, 2400, 12) || !nearTo(y, 480, 12) {
			t.Fatalf("a tap between the fingers landed on %v, %v", x, y)
		}
		x0, _ := tap(300, 60)
		if x1, _ := tap(200, 60); !nearTo(x0-x1, 100*8/k, 12) {
			t.Fatalf("100 points of the view are %v pixels at %vx", x0-x1, k)
		}
		// Two fingers to the right: the picture first, then the machine.
		slide := func(by float32) (dx, dy float64) {
			w.tt.TouchDown(1, 100, 100)
			w.tt.TouchDown(2, 200, 100)
			for i := float32(1); i <= 10; i++ {
				w.tt.Advance(16 * time.Millisecond)
				w.tt.TouchMove(1, 100+by*i/10, 100)
				w.tt.TouchMove(2, 200+by*i/10, 100)
			}
			w.tt.Advance(time.Second)
			w.tt.TouchUp(1, 100+by, 100)
			w.tt.TouchUp(2, 200+by, 100)
			w.tt.Frame()
			_, msgs := w.did()
			return wheeled(msgs)
		}
		if dx, dy := slide(60); dx != 0 || dy != 0 {
			t.Fatalf("inside the picture the wheel turned %v, %v", dx, dy)
		}
		for range 6 {
			slide(150)
		}
		if x, _ := tap(0, 100); x != 0 {
			t.Fatalf("slid to its left edge, the view begins at %v", x)
		}
		if dx, _ := slide(100); !nearTo(dx, -100*4/k, 2) {
			t.Fatalf("at its edge 100 points of the view turned the wheel %v, want %v", dx, -100*4/k)
		}
		// A line dialled again keeps the look.
		var slot *castView
		if again := w.store.openCastAt(&slot, "rr-browser", "", w.v); again.zoom != w.v.zoom {
			t.Fatal("the line dialled again lost the zoom")
		}
		closeCastAt(&slot)
		if w.tt.Click("Show the whole screen") != nil || w.v.zoom.on() {
			t.Fatal("Fit did not bring the whole screen back")
		}
		w.tt.Frame()
		if _, ok := w.tt.Find("Show the whole screen"); ok {
			t.Fatal("Fit stays over the whole screen")
		}
		w.did()
		// Nearly whole is whole.
		w.pinch(200, 125, 200, 212)
		if w.v.zoom.on() {
			t.Fatalf("left at %v", w.v.zoom.k)
		}
	})
}

// A phone turned looks at the same thing.
func TestATurnKeepsTheMiddle(t *testing.T) {
	up, side := castStand{400, 700, 3200, 2000}, castStand{800, 360, 3200, 2000}
	z := castZoom{}.pinched(up, spot{300, 300}, spot{200, 350}, 4)
	x0, y0 := z.framed(up, up.w/2, up.h/2)
	x1, y1 := z.framed(side, side.w/2, side.h/2)
	if !nearTo(x0, x1, 2) || !nearTo(y0, y1, 2) {
		t.Fatalf("turned, the middle went from %v, %v to %v, %v", x0, y0, x1, y1)
	}
}

// A finger's quick second tap is on the spot of its first, by the view's points: what is near on a
// phone is far on the screen it shows, and not so far once it is brought nearer.
func TestAFingersSecondTapIsOnTheFirst(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		tap := func(x, y float32) [2]float64 {
			w.tt.TouchDown(1, x, y)
			w.tt.Advance(60 * time.Millisecond)
			w.tt.TouchUp(1, x, y)
			w.tt.Advance(150 * time.Millisecond)
			_, msgs := w.did()
			return [2]float64{msgs[0]["x"].(float64), msgs[0]["y"].(float64)}
		}
		first := tap(100, 100)
		if second, third := tap(109, 94), tap(95, 104); second != first || third != first {
			t.Fatalf("a row of taps landed on %v, %v, %v", first, second, third)
		}
		if far := tap(130, 100); far == first {
			t.Fatal("a tap elsewhere landed on the first one's spot")
		}
		w.tt.Advance(time.Second)
		if late := tap(136, 100); late != [2]float64{1088, 800} {
			t.Fatalf("a tap a second later landed on %v", late)
		}
		// Tap, then press and drag: it is held from the spot tapped.
		tap(200, 100)
		w.tt.TouchDown(1, 206, 103)
		w.tt.TouchMove(1, 260, 103)
		w.tt.TouchUp(1, 260, 103)
		w.tt.Frame()
		kinds, msgs := w.did()
		if kinds[0] != "touchstart" || msgs[0]["x"] != 1600.0 || msgs[1]["t"] != "touchmove" || msgs[1]["x"] != 2080.0 {
			t.Fatalf("a drag after a tap: %v", msgs)
		}
	})
}

// macPage is a computer's screen: a bar, two windows with words, a dock.
func macPage() *image.RGBA {
	window := func(c *ui.Context, x, y, w, h float32, title string) {
		ui.Column(c).Absolute().Left(x).Top(y).Size(w, h).Radius(10).Background(ui.RGB(250, 250, 252)).Border(1, ui.RGB(190, 190, 200)).Padding(14).Gap(9).Clip().Children(func() {
			ui.Row(c).Gap(7).AlignItems(ui.Center).Children(func() {
				for _, dot := range []ui.Color{ui.RGB(255, 95, 87), ui.RGB(254, 188, 46), ui.RGB(40, 200, 64)} {
					ui.Box(c).Size(12, 12).Radius(6).Background(dot)
				}
				ui.Text(c, title).FontSize(14).FontWeight(600).TextColor(ui.RGB(40, 40, 46))
			})
			for i := range 16 {
				ui.Text(c, fmt.Sprintf("%d  What changed since the last version, and why it matters", i+1)).FontSize(13).TextColor(ui.RGB(50, 50, 58)).NoWrap()
			}
		})
	}
	return ui.Render(func(c *ui.Context) {
		ui.Box(c).Size(1600, 1000).Background(ui.RGB(70, 110, 160)).Children(func() {
			ui.Row(c).Absolute().Left(0).Top(0).Size(1600, 26).Padding(4, 14).Gap(18).Background(ui.RGB(232, 236, 242)).Children(func() {
				for _, word := range []string{"Finder", "File", "Edit", "View", "Go", "Window", "Help"} {
					ui.Text(c, word).FontSize(13).TextColor(ui.RGB(20, 20, 24))
				}
			})
			window(c, 80, 90, 640, 480, "Notes")
			window(c, 860, 380, 660, 480, "Release")
			ui.Row(c).Absolute().Left(560).Top(920).Size(480, 66).Radius(16).Background(ui.RGBA(255, 255, 255, .45)).Padding(9).Gap(10).Children(func() {
				for i := range 8 {
					ui.Box(c).Size(48, 48).Radius(11).Background(ui.RGB(uint8(40+i*26), 120, uint8(230-i*22)))
				}
			})
		})
	}, 1600, 1000, 1)
}

// Pictures of it, for the eyes (COOKREW_MARK_SHOTS).
func TestZoomShots(t *testing.T) {
	w := 400
	page := macPage()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, page, &jpeg.Options{Quality: 92}); err != nil {
		t.Fatal(err)
	}
	for _, shot := range []struct {
		name string
		h    int
		at   spot
		k    float64
	}{{"1x-upright", 640, spot{}, 1}, {"2x-corner-upright", 640, spot{0, 195}, 2}, {"4x-upright", 640, spot{60, 240}, 4}, {"2x-corner-side", 250, spot{400, 250}, 2}} {
		s, _ := nativeStore(t, "screen://main", nil)
		mac := &sharpMac{Source: s.src, far: true}
		s.src = mac
		v := s.openCast("c1", "", nil)
		mac.h.OnOpen()
		mac.h.OnMessage(map[string]any{"t": "ready", "w": 1600.0, "h": 1000.0, "revision": 1.0})
		mac.h.OnMessage(map[string]any{"t": "status", "state": "live", "use": "computer", "input": true})
		mac.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": b.Bytes(), "meta": map[string]any{"revision": 1.0, "displayScale": 1.0}})
		tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(s.Skin, false), "page", float32(w), float32(shot.h)) }, w, shot.h)
		tt.SetPreferences(ui.Preferences{TextScale: 1, Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse})
		if shot.k > 1 {
			v.zoom = castZoom{}.pinched(castStand{float32(w), float32(shot.h), 1600, 1000}, shot.at, shot.at, shot.k)
		}
		tt.Frame()
		markShot(t, tt, "zoom-"+shot.name)
	}
}

// On every way in, a view of a screen says with its box the pixels it has for a point of it, times
// how near its picture is, once the fingers have been off it for a moment: a pinch says one size, one
// that ends where it began says none, and Fit says the first again. The box itself stays.
func TestAScreenIsAskedForAsLargeAsItIsShown(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		w.v.screen = true // a screen's address says it before its status does
		offers := func() (out []float64) {
			w.mac.mu.Lock()
			defer w.mac.mu.Unlock()
			for _, m := range w.mac.sent {
				if m["t"] == "viewport-offer" {
					scale, _ := m["scale"].(float64)
					out = append(out, scale)
					if m["width"] != screenViewW || m["height"] != viewportMin {
						t.Errorf("the box became %v by %v", m["width"], m["height"])
					}
				}
			}
			w.mac.sent = nil
			return out
		}
		w.tt.SetScale(3)
		w.tt.Image()
		w.tt.Frame()
		if got := offers(); len(got) == 0 || got[len(got)-1] != 3 {
			t.Fatalf("a view of 3 pixels to a point said %v", got)
		}
		w.pinch(200, 125, 60, 160)
		w.tt.Advance(200 * time.Millisecond)
		if got := offers(); len(got) != 0 {
			t.Fatalf("before the zoom has stood a while it said %v", got)
		}
		w.tt.Advance(time.Second)
		want := math.Round(3*w.v.zoom.k*2) / 2
		if got := offers(); len(got) != 1 || got[0] != want {
			t.Fatalf("brought %v times nearer it said %v, want %v once", w.v.zoom.k, got, want)
		}
		// In and out again without a stop is the size it was.
		near := w.v.zoom
		w.pinch(200, 125, 60, 90)
		w.v.zoom = near
		w.tt.Advance(time.Second)
		if got := offers(); len(got) != 0 {
			t.Fatalf("back where it was it said %v", got)
		}
		if err := w.tt.Click("Show the whole screen"); err != nil {
			t.Fatal(err)
		}
		w.tt.Advance(time.Second)
		if got := offers(); len(got) != 1 || got[0] != 3 {
			t.Fatalf("whole again it said %v", got)
		}
	})
}

// A picture that comes at another size is the same screen: a zoom, the fields on it and where a tap
// lands stay where they were.
func TestAPictureOfAnotherSizeIsTheSameScreen(t *testing.T) {
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		w.v.screen = true
		w.v.tookFields(castFields{revision: 1, focusEditable: true, focusMode: "password", fields: []castField{{rect: [4]float64{1600, 800, 400, 40}}}}, nowMs())
		w.pinch(200, 125, 60, 160)
		w.did()
		before := w.v.zoom
		w.mac.h.OnMessage(map[string]any{"t": "frame", "seq": 2.0, "jpeg": jpegOf(t, 1280, 800), "meta": map[string]any{"revision": 1.0, "displayScale": 0.8}})
		w.settle()
		w.tt.Frame()
		if w.v.zoom != before || w.v.frameW != 1280 {
			t.Fatalf("the zoom went from %v to %v, the frame is %v wide", before, w.v.zoom, w.v.frameW)
		}
		if _, ok := w.v.fields.at(700, 330, 0); !ok || w.v.p3FocusMode() != "password" {
			t.Fatalf("the field is at %v, its keyboard %q", w.v.fields.fields[0].rect, w.v.p3FocusMode())
		}
		w.tt.TouchDown(1, 200, 125)
		w.tt.TouchUp(1, 200, 125)
		w.tt.Frame()
		if _, msgs := w.did(); !nearTo(msgs[0]["x"].(float64), 640, 6) || !nearTo(msgs[0]["y"].(float64), 400, 6) {
			t.Fatalf("a tap in the middle landed on %v", msgs[0])
		}
	})
}
