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

// rimView is three keys of the press language under a root that sees every press, as the app's
// does (view.go): a row as wide as a column, a finger's square and a pointer's small one.
func rimView(clicks map[string]int) func(c *ui.Context) {
	return func(c *ui.Context) {
		ui.Column(c).Size(300, 200).Padding(20).Gap(20).Background(ui.RGB(255, 255, 255)).ObserveInput(func(ev ui.InputEvent) { tapPressCame(ev, 0, 0) }).Children(func() {
			for _, key := range []struct {
				name string
				w, h float32
			}{{"wide", 180, 32}, {"square", 44, 44}, {"small", 24, 24}} {
				tapFeel(ui.Box(c).Size(key.w, key.h).Shrink(0).Label(key.name).OnClick(func() { clicks[key.name]++ }), ui.RGB(0, 0, 0), 4)
			}
		})
	}
}

// rimPoints is the middle of r and eight points a quarter of a point inside its edges: their
// middles and the corners.
func rimPoints(r ui.Rect) [][2]float32 {
	const in = 0.25
	xs := [3]float32{r.X + in, r.X + r.W/2, r.X + r.W - in}
	ys := [3]float32{r.Y + in, r.Y + r.H/2, r.Y + r.H - in}
	var out [][2]float32
	for _, y := range ys {
		for _, x := range xs {
			out = append(out, [2]float32{x, y})
		}
	}
	return out
}

// A press on a key's rim clicks it, by a pointer and by a finger: the give held the key's middle
// still, which took its rim from under the press, and the release there clicked nothing. A row
// 180 wide lost 2 points at each end.
func TestAPressOnAKeysRimClicksIt(t *testing.T) {
	for _, finger := range []bool{false, true} {
		clicks := map[string]int{}
		tt := ui.NewTester(rimView(clicks), 300, 200)
		tt.Frame()
		for _, name := range []string{"wide", "square", "small"} {
			r, ok := tt.Find(name)
			if !ok {
				t.Fatalf("no key %q", name)
			}
			for _, p := range rimPoints(r) {
				was := clicks[name]
				if finger {
					tt.FingerDown(p[0], p[1])
					tt.Frame()
					tt.Advance(120 * time.Millisecond)
					tt.Frame()
					tt.FingerUp(p[0], p[1])
				} else {
					tt.Press(p[0], p[1])
					tt.Frame()
					tt.Release(p[0], p[1])
					tt.Move(-10, -10)
				}
				tt.Frame()
				if got := clicks[name] - was; got != 1 {
					t.Errorf("finger %v: a press at %.2f, %.2f of %q (%v by %v at %v, %v) clicked it %d times", finger, p[0], p[1], name, r.W, r.H, r.X, r.Y, got)
				}
			}
		}
	}
}

// The give is the middle's, as it was, for a press away from the rim: the key shrinks the same
// at both ends. By the rim, the end the press came down by holds still.
func TestTheGiveHoldsTheEndThePressCameDownBy(t *testing.T) {
	clicks := map[string]int{}
	tt := ui.NewTester(rimView(clicks), 300, 200)
	tt.Frame()
	r, _ := tt.Find("wide")
	pressed := func(x, y float32) ui.Rect {
		tt.Press(x, y)
		tt.Frame()
		tt.Frame()
		got, _ := tt.Find("wide")
		tt.CancelPress()
		tt.Move(-10, -10)
		tt.Frame()
		return got
	}
	near := func(a, b float32) bool { return a-b < 0.05 && b-a < 0.05 }
	if got := pressed(r.X+r.W/2, r.Y+r.H/2); !near(got.X-r.X, r.X+r.W-got.X-got.W) || got.W >= r.W {
		t.Fatalf("pressed in its middle the key shows at %+v of %+v: the give is not the middle's", got, r)
	}
	if got := pressed(r.X+1, r.Y+r.H/2); !near(got.X, r.X) || got.W >= r.W {
		t.Fatalf("pressed by its left end the key shows at %+v of %+v: that end moved", got, r)
	}
	if got := pressed(r.X+r.W-1, r.Y+r.H/2); !near(got.X+got.W, r.X+r.W) || got.W >= r.W {
		t.Fatalf("pressed by its right end the key shows at %+v of %+v: that end moved", got, r)
	}
}

// rimMiddles is the middles of r's four edges, a quarter of a point inside them: a key's round
// corners are not its own, its edges are.
func rimMiddles(r ui.Rect) [][2]float32 {
	const in = 0.25
	return [][2]float32{{r.X + in, r.Y + r.H/2}, {r.X + r.W - in, r.Y + r.H/2}, {r.X + r.W/2, r.Y + in}, {r.X + r.W/2, r.Y + r.H - in}}
}

// On a phone a finger on the rim of a key clicks it, on every way in, through the app's own
// root: the capsule's two icons to their edges (where they meet, a finger opened neither list),
// and a page's address to its ends (in 0.8.385 its last 2 points by the pin gave and opened
// nothing, measured on the released page).
func TestAFingerOnAKeysRimClicksItOnEverySource(t *testing.T) {
	asShipped(t)
	underAFinger(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		setFaceLook(mobileInk(InkOf("ink", false), 390))
		sw.settle()
		tap := func(x, y float32) { // put down, held through a frame that shows the give, lifted
			tt.FingerDown(x, y)
			tt.Frame()
			tt.Advance(120 * time.Millisecond)
			tt.Frame()
			tt.FingerUp(x, y)
			tt.Frame()
		}
		for _, which := range []string{"agents", "artifacts"} {
			r := pressAt(t, tt, map[string]string{"agents": "Agents, ", "artifacts": "Artifacts, "}[which])
			for _, p := range rimMiddles(r) {
				s.p6.pending = ""
				tt.Frame()
				tap(p[0], p[1])
				if s.p6.pending != which {
					t.Errorf("a finger at %.2f, %.2f of the %s icon's %v by %v opened %q", p[0]-r.X, p[1]-r.Y, which, r.W, r.H, s.p6.pending)
				}
			}
		}
		s.p6.pending = ""
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		s.openItem("rr-browser")
		sw.settle()
		r := pressAt(t, tt, "Address: ")
		for _, p := range rimMiddles(r) {
			s.browser.editing = false
			tt.Frame()
			tt.Frame()
			tap(p[0], p[1])
			if !s.browser.editing {
				t.Errorf("a finger at %.2f, %.2f of the address's %v by %v did not open it for writing", p[0]-r.X, p[1]-r.Y, r.W, r.H)
			}
		}
	})
}

// Where what is round a key shows it somewhere else than it is laid out, the press cannot be
// told on its box: the give stays the middle's, as it was.
func TestTheGiveIsTheMiddlesUnderAPose(t *testing.T) {
	view := func(c *ui.Context) {
		ui.Column(c).Size(300, 200).Padding(20).Background(ui.RGB(255, 255, 255)).ObserveInput(func(ev ui.InputEvent) { tapPressCame(ev, 0, 0) }).Children(func() {
			ui.Box(c).Translate(60, 40).Children(func() {
				tapFeel(ui.Box(c).Size(180, 32).Label("moved").OnClick(func() {}), ui.RGB(0, 0, 0), 4)
			})
		})
	}
	tt := ui.NewTester(view, 300, 200)
	tt.Frame()
	r, _ := tt.Find("moved")
	if r.X != 80 || r.Y != 60 {
		t.Fatalf("the key shows at %+v, want 80, 60: the test's pose is not there", r)
	}
	// On the key as it shows, and by the right end of where it is laid out (20 to 200).
	tt.Press(197, r.Y+r.H/2)
	tt.Frame()
	tt.Frame()
	got, _ := tt.Find("moved")
	if d := (got.X - r.X) - (r.X + r.W - got.X - got.W); got.W >= r.W || d > 0.05 || d < -0.05 {
		t.Fatalf("pressed under a pose the key shows at %+v of %+v: the give is not the middle's", got, r)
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
