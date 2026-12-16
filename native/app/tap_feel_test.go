package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// One button with the press language over a white page: its veil is black,
// so the pixel at its middle tells rest, hover and press apart.
func tapFeelView(disabled bool, clicks *int) func(c *ui.Context) {
	return func(c *ui.Context) {
		ui.Box(c).Size(300, 200).Background(ui.RGB(255, 255, 255)).Children(func() {
			b := ui.Box(c).Size(120, 40).Radius(8).Label("tap").Disabled(disabled).OnClick(func() { *clicks++ })
			tapFeel(b, ui.RGB(0, 0, 0), 8)
		})
	}
}

func tapMiddle(t *testing.T, tt *ui.Tester) (x, y float32, lum uint8) {
	t.Helper()
	r, ok := tt.Find("tap")
	if !ok {
		t.Fatal("no button")
	}
	x, y = r.X+r.W/2, r.Y+r.H/2
	img := tt.Image()
	s := img.Bounds().Dx() / 300
	return x, y, img.RGBAAt(int(x)*s, int(y)*s).R
}

func TestTapFeelVeilsHoverAndPressDeeper(t *testing.T) {
	var clicks int
	tt := ui.NewTester(tapFeelView(false, &clicks), 300, 200)
	tt.Frame()
	x, y, rest := tapMiddle(t, tt)
	tt.Move(x, y)
	tt.Frame()
	_, _, hover := tapMiddle(t, tt)
	if tt.Cursor() != ui.CursorPointer {
		t.Fatalf("no pointing hand over a button: %v", tt.Cursor())
	}
	tt.Press(x, y)
	tt.Frame()
	_, _, down := tapMiddle(t, tt)
	tt.Release(x, y)
	tt.Frame()
	if !(rest > hover && hover > down) {
		t.Fatalf("rest %d, hover %d, press %d: the veil must deepen from rest to hover to press", rest, hover, down)
	}
	if clicks != 1 {
		t.Fatalf("the press language took the click: %d clicks", clicks)
	}
}

func TestTapFeelLeavesADisabledButtonAlone(t *testing.T) {
	var clicks int
	tt := ui.NewTester(tapFeelView(true, &clicks), 300, 200)
	tt.Frame()
	x, y, rest := tapMiddle(t, tt)
	tt.Move(x, y)
	tt.Press(x, y)
	tt.Frame()
	_, _, down := tapMiddle(t, tt)
	tt.Release(x, y)
	if down != rest || tt.Cursor() == ui.CursorPointer {
		t.Fatalf("a disabled button answered the press: rest %d, press %d, cursor %v", rest, down, tt.Cursor())
	}
}

func TestTapVeilShares(t *testing.T) {
	if tapVeil(false, false) != 0 || tapVeil(false, true) != tapHoverVeil || tapVeil(true, true) != tapPressVeil {
		t.Fatal("veil shares")
	}
	if v := veilOf(ui.RGB(10, 20, 30), 0.5); v.A != 128 || v.R != 10 {
		t.Fatalf("veilOf: %+v", v)
	}
}

// A press builds the view as a plain button's does, once: the give is a transform held for the
// press, not an animated pose, which built the whole view some 20 times a frame under a press.
func TestTapFeelPressBuildsOnce(t *testing.T) {
	count := func(feel bool) (hover, press, release int) {
		builds := 0
		view := func(c *ui.Context) {
			builds++
			ui.Box(c).Size(300, 200).Children(func() {
				b := ui.Box(c).Size(120, 40).Radius(8).Label("tap").OnClick(func() {})
				if feel {
					tapFeel(b, ui.RGB(0, 0, 0), 8)
				}
			})
		}
		tt := ui.NewTester(view, 300, 200)
		tt.Frame()
		r, _ := tt.Find("tap")
		step := func(do func()) int {
			b0 := builds
			do()
			tt.Advance(16 * time.Millisecond)
			return builds - b0
		}
		hover = step(func() { tt.Move(r.X+5, r.Y+5) })
		press = step(func() { tt.Press(r.X+5, r.Y+5) })
		release = step(func() { tt.Release(r.X+5, r.Y+5) })
		return
	}
	h0, p0, r0 := count(false)
	h1, p1, r1 := count(true)
	if h1 > h0 || p1 > p0 || r1 > r0 {
		t.Fatalf("the press language builds more: hover %d/%d, press %d/%d, release %d/%d (plain/feel)", h0, h1, p0, p1, r0, r1)
	}
}

// The give stays a few points on a wide row, and a button's 3%.
func TestTapGiveIsCapped(t *testing.T) {
	if g := tapGiveFor(ui.Rect{W: 60, H: 28}); g != tapPressScale {
		t.Fatalf("a button gives %v, want %v", g, tapPressScale)
	}
	if g := tapGiveFor(ui.Rect{W: 400, H: 30}); 400*(1-g) > tapGiveMost+0.01 {
		t.Fatalf("a 400-wide row gives %v points", 400*(1-g))
	}
}
