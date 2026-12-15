package app

import (
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// prompt/FaceTip.tsx: the folded face's tip, the pointer resting on the face, against
// parity/ref/p8-facetip.png (ref-p8.mjs facetip: the agents stop, nobody in the box).
func TestP8ParityFaceTip(t *testing.T) {
	s, settle := p2Store(t)
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	time.Sleep(50 * testSlow * time.Millisecond)
	settle()
	view.Frame()
	view.Move(811-6, 723)
	view.Frame()
	view.Move(811, 723)
	view.Frame()
	// Not yet: the tip waits for the pointer to rest (TIP_DELAY_MS).
	if view.HasText("click, or press") {
		t.Fatal("the tip came before the pointer rested")
	}
	time.Sleep(faceTipDelay + 50*time.Millisecond*testSlow)
	settle()
	view.Frame()
	if !view.HasText("click, or press") {
		t.Fatalf("no tip after resting: %q", view.Texts())
	}
	got := view.Image()
	writePNG(t, filepath.Join(out, "p8-facetip.png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p8-facetip.png"))
	if err != nil {
		t.Fatalf("no reference (%v); run parity/ref-p8.mjs facetip", err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	// The tip and its lift. Its runs are text at 11px, and Chrome and MyGo raster the tip's serif
	// ("Claude Code") differently: every glyph edge moves, while the pill's place and its 25px
	// height hold (its width 3px wider). The budget covers that raster, not a layout change — a
	// tip in the wrong place, at another size or missing stays well past it.
	crop := image.Rect(522, 660, 840, 704)
	m, o, diff := compare(got.SubImage(crop), ref.(sub).SubImage(crop))
	writePNG(t, filepath.Join(out, "p8-facetip-diff.png"), diff)
	t.Logf("facetip %v mean |Δ| %.2f / 255, %.1f%% off", crop, m, o*100)
	if m > 10 || o > 0.08 {
		t.Errorf("facetip drifted from the renderer: mean %.2f (budget 10.00), off %.1f%% (budget 8.0%%)", m, o*100)
	}
}

// A press on the face takes the tip; it comes again only after the pointer leaves and rests anew.
func TestFaceTipGoesWithAPress(t *testing.T) {
	s, settle := p2Store(t)
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	settle()
	view.Move(811, 723)
	view.Frame()
	time.Sleep(faceTipDelay + 50*time.Millisecond*testSlow)
	settle()
	view.Frame()
	if !view.HasText("click, or press") {
		t.Fatal("no tip")
	}
	s.pr.tipGone = true // what the face's OnClick does before it opens the box
	view.Frame()
	if view.HasText("click, or press") {
		t.Fatal("the tip stayed through a press")
	}
	view.Move(400, 300)
	view.Frame()
	if s.pr.tipGone || !s.pr.tipSince.IsZero() {
		t.Fatalf("leaving did not reset the tip: %+v %v", s.pr.tipGone, s.pr.tipSince)
	}
}
