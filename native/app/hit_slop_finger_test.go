package app

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A FINGER IS NOT A MOUSE. The toolkit aims a finger that lands on what takes no press at the
// nearest thing that does, up to 14 points off (ui/touch.go · aimTouch), and it asks only the
// innermost element under the finger. A key drawn inside the clear box that takes its press
// (hit_slop.go) was that innermost element, so a finger on the key itself was a finger on
// nothing: in 0.8.378 the right of the capsule's Agents icon opened Artifacts. Every test of the
// slop pressed with a mouse (ClickAt), which is not aimed, and passed. These press with a finger.
// See postmortem/2026-12-01-a-finger-on-one-key-pressed-the-key-beside-it.md.

// fingerTap is a finger put down and lifted at x, y.
func fingerTap(tt *ui.Tester, x, y float32) {
	tt.FingerDown(x, y)
	tt.FingerUp(x, y)
	tt.Frame()
}

// fingerGives is the name of what gives under a finger put down at x, y, and "" when nothing
// does: what is pressed is drawn a little smaller (tap_feel.go). The finger is taken away
// again and nothing is clicked.
func fingerGives(tt *ui.Tester, x, y float32) string { return pressGives(tt, x, y, false) }

// mouseGives is fingerGives for a mouse, which presses what is under it and is aimed nowhere.
func mouseGives(tt *ui.Tester, x, y float32) string { return pressGives(tt, x, y, true) }

func pressGives(tt *ui.Tester, x, y float32, mouse bool) string {
	before := tt.AccessAll()
	if mouse {
		tt.Press(x, y)
	} else {
		tt.FingerDown(x, y)
		tt.Frame()
		tt.Advance(110 * time.Millisecond) // over what scrolls a finger presses after the tap delay
	}
	tt.Frame()
	tt.Frame()
	now := tt.AccessAll()
	name, area := "", float32(0)
	if len(now) == len(before) {
		for i := range now {
			a, b := before[i].Bounds, now[i].Bounds
			gave := (a.W-b.W > 0.15 || a.H-b.H > 0.15) && b.W <= a.W+0.01 && b.H <= a.H+0.01
			// What is inside the key gives with it: the key is the largest that did.
			if gave && a.W*a.H > area {
				name, area = before[i].Name, a.W*a.H
			}
		}
	}
	if mouse {
		tt.CancelPress()
		tt.Move(-10, -10) // off the window: under a mouse left over a key, the next finger's press does not show
	} else {
		tt.FingerCancel()
	}
	tt.Frame()
	return name
}

// fingerOwns is a finger over the last key on the screen whose name begins with prefix: at its
// middle it presses the key, and at each point of a lattice over what takes the key's press,
// from 1 inside its edges, it presses what a mouse there presses. (A mouse is the measure: where
// something else stands over a part of the key, that part is the other thing's for both.)
func fingerOwns(t *testing.T, tt *ui.Tester, prefix string) {
	t.Helper()
	name := ""
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, prefix) && !n.Offscreen {
			name = n.Name
		}
	}
	r := pressAt(t, tt, prefix)
	if got := fingerGives(tt, r.X+r.W/2, r.Y+r.H/2); got != name {
		t.Errorf("a finger at the middle of %q's %v by %v pressed %q", name, r.W, r.H, got)
	}
	for _, x := range []float32{1, r.W / 4, r.W / 2, r.W * 3 / 4, r.W - 1} {
		for _, y := range []float32{1, r.H / 4, r.H / 2, r.H * 3 / 4, r.H - 1} {
			if finger, mouse := fingerGives(tt, r.X+x, r.Y+y), mouseGives(tt, r.X+x, r.Y+y); finger != mouse {
				t.Errorf("at %v, %v of %q's %v by %v a finger pressed %q and a mouse %q", x, y, name, r.W, r.H, finger, mouse)
			}
		}
	}
}

// across is the points from lo to hi, step apart, and hi itself.
func across(lo, hi, step float32) []float32 {
	var out []float32
	for v := lo; v < hi; v += step {
		out = append(out, v)
	}
	return append(out, hi)
}

// Two keys side by side, each in its slop, whose press areas meet half way between them: a
// finger anywhere on a key's area presses that key and never the one beside it, in each form
// of the slop.
func TestAFingerAnywhereOnASlopKeyIsItsOwn(t *testing.T) {
	underAFinger(t)
	k := InkOf("ink", false)
	names := [2]string{"first", "second"}
	var pressed [2]int
	face := func(c *ui.Context) {
		slopFace(ui.Box(c).Size(30, 28).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center)).Children(func() {
			ui.Text(c, "x").FontSize(14)
		})
	}
	key := func(c *ui.Context, i int, box func(m slop) ui.Element) {
		m := hitSlop(c, 30, 28, 3, 8)
		tapFeelIn(box(m).Label(names[i]).OnClick(func() { pressed[i]++ }), k.Ink, k.R(6), m).Children(func() { face(c) })
	}
	forms := map[string]func(c *ui.Context){
		"slopBox": func(c *ui.Context) {
			ui.Row(c).Height(28).Gap(6).AlignItems(ui.Center).Children(func() {
				for i := range names {
					key(c, i, func(m slop) ui.Element { return slopBox(c, 30, 28, m) })
				}
			})
		},
		"slopRound": func(c *ui.Context) {
			ui.Row(c).Height(28).Gap(6).AlignItems(ui.Center).Children(func() {
				for i := range names {
					key(c, i, func(m slop) ui.Element { return slopRound(c, m) })
				}
			})
		},
		"slopBoxAt": func(c *ui.Context) {
			ui.Box(c).Size(120, 48).Children(func() {
				for i := range names {
					key(c, i, func(m slop) ui.Element { return slopBoxAt(c, float32(46-36*i), 10, 30, 28, m) })
				}
			})
		},
	}
	for form, build := range forms {
		pressed = [2]int{}
		tt := ui.NewTester(func(c *ui.Context) {
			// The root tells the give where a press came down, as the app's does (view.go).
			ui.Column(c).Size(300, 200).Padding(70).ObserveInput(func(ev ui.InputEvent) { tapPressCame(ev, 0, 0) }).Children(func() { build(c) })
		}, 300, 200)
		tt.Frame()
		at := keysOf(t, tt, names[0], names[1])
		if a, b := at[names[0]], at[names[1]]; a.W != 36 || a.H != 44 || b.X != a.X+a.W {
			t.Fatalf("%s: the keys take their presses in %v and %v, want 36 by 44 each and side by side", form, a, b)
		}
		for i, name := range names {
			r := at[name]
			var stray []string
			taps := 0
			// To a quarter of a point inside its edges: a pressed key gives without leaving the
			// finger (tap_feel.go · tapGiveHolds), so where two keys meet there is no point that
			// is neither's.
			for _, x := range across(r.X+0.25, r.X+r.W-0.25, 1.5) {
				for _, y := range across(r.Y+0.25, r.Y+r.H-0.25, 2.5) {
					want := pressed
					want[i]++
					fingerTap(tt, x, y)
					taps++
					if pressed != want {
						if len(stray) < 6 {
							stray = append(stray, fmt.Sprintf("%v, %v", x-r.X, y-r.Y))
						}
						pressed = want
					}
				}
			}
			if len(stray) > 0 {
				t.Errorf("%s: of %d fingers on the %s key some were not its own, the first at %v of its %v by %v", form, taps, name, stray, r.W, r.H)
			}
		}
	}
}

// Lanes add keys in parallel, and a key drawn in its slop without slopFace passes every test
// that presses with a mouse. So the rule is read off the source: a function draws as many
// faces through slopFace as it makes slop boxes.
func TestEverySlopKeyDrawsItsFaceThroughSlopFace(t *testing.T) {
	// A pip of an artifact's pager has no face inside its box: the box paints the pip itself.
	paintsItself := map[string]int{"itemPager": 1}
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	var bare []string
	boxes := 0
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "hit_slop.go" {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Contains(src, []byte("slop")) {
			continue
		}
		file, err := parser.ParseFile(fset, f, src, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range file.Decls {
			fn, ok := d.(*ast.FuncDecl)
			if !ok || fn.Body == nil {
				continue
			}
			made, faced := 0, 0
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				if call, ok := n.(*ast.CallExpr); ok {
					if id, ok := call.Fun.(*ast.Ident); ok {
						switch id.Name {
						case "slopBox", "slopBoxAt", "slopRound":
							made++
						case "slopFace":
							faced++
						}
					}
				}
				return true
			})
			boxes += made
			if faced < made-paintsItself[fn.Name.Name] {
				bare = append(bare, fmt.Sprintf("%s · %s draws %d of its %d", f, fn.Name.Name, faced, made))
			}
		}
	}
	if boxes < 20 {
		t.Fatalf("%d slop boxes found in the sources: the search is not reading them", boxes)
	}
	if len(bare) > 0 {
		t.Fatalf("a key drawn in its slop without slopFace (hit_slop.go): a finger on it goes to the key beside it: %v", bare)
	}
}

// On a phone a finger on a key presses that key, wherever on it the finger is, on every way
// in: the capsule's two icons open their own lists, the bar's magnifier and an artifact's head
// keys are their own from edge to edge.
func TestAFingerOnAPhonesKeyPressesItOnEverySource(t *testing.T) {
	asShipped(t)
	underAFinger(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		setFaceLook(mobileInk(InkOf("ink", false), 390))
		sw.settle()
		// The capsule: a tap opens the list of the icon the finger is on.
		for _, which := range []string{"agents", "artifacts"} {
			r := pressAt(t, tt, map[string]string{"agents": "Agents, ", "artifacts": "Artifacts, "}[which])
			for x := r.X + 1; x <= r.X+r.W-1; x += 3 {
				for _, y := range []float32{r.Y + 1, r.Y + r.H/2, r.Y + r.H - 1} {
					s.p6.pending = ""
					tt.Frame()
					fingerTap(tt, x, y)
					if s.p6.pending != which {
						t.Fatalf("a finger at %v, %v of the %s icon's %v by %v opened %q", x-r.X, y-r.Y, which, r.W, r.H, s.p6.pending)
					}
				}
			}
		}
		s.p6.pending = ""
		sw.settle()
		fingerOwns(t, tt, "Search the board")
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		sw.settle()
		s.openItem("rr-note")
		sw.settle()
		// The pin beside them shows no give to tell its press by: it is not asked here.
		for _, key := range []string{"Back to " + a.Name, "Full screen", "Remove release-checklist"} {
			fingerOwns(t, tt, key)
		}
	})
}

// On a phone a finger on a key's own words presses the key, on every way in. The model's line
// in an agent's head and a page's address under its name stand in a band that drags the card,
// and an artifact's card under a turn stands under that turn's keys: a finger on their words
// was a finger on nothing, and was aimed at the band (the press did nothing) or at the key over
// the card.
func TestAFingerOnAKeysWordsPressesItOnEverySource(t *testing.T) {
	asShipped(t)
	underAFinger(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		setFaceLook(mobileInk(InkOf("ink", false), 390))
		sw.settle()
		fingerOwns(t, tt, "Open artifact: Release notes") // the card, under the reply it came with
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		s.look = LookChat
		sw.settle()
		fingerOwns(t, tt, "Model and effort: ")
		s.openItem("rr-browser")
		sw.settle()
		fingerOwns(t, tt, "Address: ")
	})
}
