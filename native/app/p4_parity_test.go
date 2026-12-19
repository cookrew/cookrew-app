package app

import (
	"context"
	"encoding/json"
	"image"
	"image/draw"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
)

// P4's references: a roster row's ink avatar and turn block (ref-p4.mjs ·
// board), a browser card's chrome (card) and the sealed slot (slot, setslot).
// The rows are the fixture's own agents, at the phases its activity leaves
// them in.
//
//	go test ./app -run P4Parity -v

// p4RosterRow is one of the fixture's agents as a roster row reads it.
func p4RosterRow(t *testing.T, fx Fixture, id string) (boardRow, *TurnView) {
	t.Helper()
	var r boardRow
	var canvas Workspace
	if err := json.Unmarshal(fx.Canvas, &canvas); err != nil {
		t.Fatal(err)
	}
	for _, n := range canvas.Nodes {
		if n.ID == id {
			r = boardRow{id: id, name: n.Name, kind: "agent", preset: n.Preset, orch: n.Orch, active: true}
		}
	}
	if r.id == "" {
		t.Fatalf("no node %s in the fixture", id)
	}
	for _, a := range fx.Activity {
		if a.TerminalID == id {
			r.phase = a.Phase
			tv := TurnViewOf(&a)
			return r, &tv
		}
	}
	return r, nil
}

func p4Activity(fx Fixture, id string) *Activity {
	for i := range fx.Activity {
		if fx.Activity[i].TerminalID == id {
			return &fx.Activity[i]
		}
	}
	return nil
}

// p4DrawRow draws one row on the reference's cream at the row width that
// gives the same words 478 across as the renderer's 534-wide row (whose 3px
// rail this part does not include: 531 = 534 − 3).
func p4DrawRow(t *testing.T, fx Fixture, r boardRow, tv *TurnView, height float32) *ui.Tester {
	t.Helper()
	RegisterFonts()
	k := InkOf("ink", false)
	s := &Store{}
	s.p6.faceAt = func() float64 { return 0 } // the reference holds its moving faces at their first frame (as p6Store)
	// The row reads its agent's activity out of the store, as the board's does.
	for _, a := range fx.Activity {
		if a.TerminalID == r.id {
			s.putActivity(a)
		}
	}
	chips := p4RowChips(r, false)
	view := func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Card).Children(func() {
			s.p4BoardRowBody(c, k, r, tv, func(c *ui.Context) {
				for _, chip := range chips {
					chip(c)
				}
			})
		})
	}
	tester := ui.NewTester(view, 531, int(height))
	tester.Frame()
	return tester
}

// p4Crop lifts a rectangle out of an image onto its own canvas, so two crops
// taken at different origins compare pixel for pixel.
func p4Crop(img image.Image, r image.Rectangle) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, r.Dx(), r.Dy()))
	draw.Draw(out, out.Bounds(), img, r.Min, draw.Src)
	return out
}

// p4Compare compares a crop of the drawing with the same crop of the reference.
func p4Compare(t *testing.T, got image.Image, tag, refName string, refCrop, gotCrop image.Rectangle, mean, off float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", refName))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p4.mjs", refName, err)
	}
	g := p4Crop(got, gotCrop)
	r := p4Crop(ref, refCrop)
	m, o, diff := compare(g, r)
	writePNG(t, filepath.Join(out, refName[:len(refName)-4]+"-"+tag+"-got.png"), got)
	writePNG(t, filepath.Join(out, refName[:len(refName)-4]+"-"+tag+"-diff.png"), diff)
	t.Logf("%-22s got %v ref %v mean |Δ| %.2f / 255, %.1f%% off by >32", refName, gotCrop, refCrop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s drifted: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%)", refName, m, mean, o*100, off*100)
	}
}

// The rows the reference shot, in its order: a done turn, a resting one, one
// that needs you, and one working — each its own avatar and its own turn.
//
// The notes row's turn block is NOT compared: its row lands on a 0.8 DIP
// baseline (agent-side-roster's list scrolls to a fractional offset there) and
// the renderer draws that line one physical pixel above the whole DIP MyGo's
// text grid rounds to. Its face IS compared, and the turn block's own states
// (a question asked, the newest call, what it says now, a needs-you dot) are
// measured on the three rows that sit on whole DIPs.
var p4Rows = []struct {
	id     string
	name   string
	avatar image.Rectangle // in parity/ref/p4-board.png
	turn   image.Rectangle // zero: no turn comparison for this row
	height float32
}{
	{"rr-checker", "checker", image.Rect(634, 138, 658, 162), image.Rect(667, 159, 1145, 197), 96},
	{"rr-notes", "notes", image.Rect(634, 229, 658, 253), image.Rectangle{}, 96},
	{"rr-planner", "planner", image.Rect(634, 320, 658, 344), image.Rect(667, 341, 1145, 379), 96},
	{"rr-reviewer", "reviewer", image.Rect(634, 410, 658, 434), image.Rect(667, 431, 1145, 486), 120},
}

func TestP4Parity(t *testing.T) {
	fx := loadFixture(t)
	for _, row := range p4Rows {
		row := row
		t.Run(row.name, func(t *testing.T) {
			r, tv := p4RosterRow(t, fx, row.id)
			tester := p4DrawRow(t, fx, r, tv, row.height)
			got := tester.Image()
			// The same boxes, from this row's own origin (padding 8 10, face 24, gap 9).
			p4Compare(t, got, row.name+"-avatar", "p4-board.png", row.avatar, image.Rect(10, 8, 34, 32), 4.5, 0.06)
			if !row.turn.Empty() {
				p4Compare(t, got, row.name+"-turn", "p4-board.png", row.turn, image.Rect(43, 29, 43+row.turn.Dx(), 29+row.turn.Dy()), 4.5, 0.06)
			}
		})
	}
}

var _ = context.Background

// p4Card draws the reference's browser card (ref-p4.mjs · card) at 384×240 on
// the cream the canvas gives it.
func p4Card(t *testing.T) *ui.Tester {
	t.Helper()
	RegisterFonts()
	k := InkOf("ink", false)
	s := &Store{}
	card := Card{ID: "rr-release-notes", Kind: "browser", Name: "Release notes", URL: "https://notes.example/release-notes.html"}
	view := func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Card).Children(func() {
			At(s.browserNode(c, k, card, 384, 240, false, func() {}), 0, 0)
		})
	}
	tester := ui.NewTester(view, 384, 240)
	tester.Frame()
	return tester
}

func TestP4CardParity(t *testing.T) {
	tester := p4Card(t)
	got := tester.Image()
	// The reference is the card's own border box, shot at (60, 210).
	p4Compare(t, got, "card", "p4-card.png", image.Rect(0, 0, 384, 240), image.Rect(0, 0, 384, 240), 4.5, 0.06)
}

// TestP4ExternalParity is nodes/OpenExternal.tsx on its own: the control in
// the card head's clothes (22×18, muted, the page's own head behind it).
func TestP4ExternalParity(t *testing.T) {
	t.Helper()
	RegisterFonts()
	k := InkOf("ink", false)
	s := &Store{}
	view := func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Paper2).Children(func() {
			At(s.p4ExternalButton(c, k, nil, "https://notes.example/release-notes.html"), 10, 10)
		})
	}
	tester := ui.NewTester(view, 60, 40)
	tester.Frame()
	// The reference's button sits at (121.81, 8) in the card's own box.
	p4Compare(t, tester.Image(), "card-external", "p4-card.png", image.Rect(122, 8, 144, 26), image.Rect(10, 10, 32, 28), 4.5, 0.06)
}
