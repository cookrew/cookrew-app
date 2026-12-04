package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACT CARD, ANYWHERE (owner, 2026-12-04; docs/media-cards-2026-12-04.html P2/P3): a thumb pulled out
// of the full view's column floats over the transcript where it is let go; its head moves it, near the column it
// snaps back in; × docks it, ⤢ opens it in full; leaving the agent's full view puts every float back.
func TestArtifactFloatsAndSnaps(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-planner")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	fl := &s.deep.arts.fl
	centre := func(label string) (float32, float32) {
		t.Helper()
		r, ok := tt.Find(label)
		if !ok {
			t.Fatalf("no %q on screen: %q", label, tt.Texts())
		}
		return r.X + r.W/2, r.Y + r.H/2
	}
	drag := func(x0, y0, x1, y1 float32) {
		t.Helper()
		tt.Press(x0, y0)
		tt.Frame()
		for i := 1; i <= 6; i++ {
			f := float32(i) / 6
			tt.Move(x0+(x1-x0)*f, y0+(y1-y0)*f)
			tt.Frame()
		}
		tt.Release(x1, y1)
		tt.Frame()
		tt.Frame()
	}
	pullOut := func(toX, toY float32) {
		t.Helper()
		x, y := centre("release-checklist")
		drag(x, y, toX, toY)
		if fl.cards["rr-note"] == nil {
			t.Fatalf("the thumb pulled out made no float (floats %v)", fl.order)
		}
	}

	// Out of the column: a float where it was let go, and the attach panel left alone.
	pullOut(400, 300)
	f := fl.cards["rr-note"]
	if 400 < f.x || 400 > f.x+f.w {
		t.Errorf("the float is not under the pointer: %+v", *f)
	}
	if s.deep.arts.open == "rr-note" {
		t.Error("pulling the thumb out also opened it under the transcript")
	}
	if _, ok := tt.Find("Move release-checklist"); !ok {
		t.Fatalf("no float head: %q", tt.Texts())
	}
	// Its head moves it, and let go away from the column it stays there.
	x0 := f.x
	hx, hy := centre("Move release-checklist")
	drag(hx, hy, hx-120, hy+40)
	if f = fl.cards["rr-note"]; f == nil || f.x > x0-100 || f.docking {
		t.Fatalf("the head did not move the float, or it docked: %+v", f)
	}
	// Near the column: the column lights mid-drag, and let go the card snaps back in.
	hx, hy = centre("Move release-checklist")
	colX := fl.geo.colX
	tt.Press(hx, hy)
	tt.Frame()
	target := hx + (colX - (f.x + f.w)) + 20
	for i := 1; i <= 6; i++ {
		tt.Move(hx+(target-hx)*float32(i)/6, hy)
		tt.Frame()
	}
	if fl.hot != "rr-note" {
		t.Errorf("the column did not light near it (hot %q, right edge %.0f, column %.0f)", fl.hot, f.x+f.w, colX)
	}
	tt.Release(target, hy)
	tt.Frame()
	pump("the snap", func() bool { tt.Advance(50e6); tt.Frame(); return fl.cards["rr-note"] == nil })
	if fl.hot != "" {
		t.Errorf("the column still lit after the snap: %q", fl.hot)
	}
	if _, ok := tt.Find("release-checklist"); !ok {
		t.Fatal("the docked card is not back in the column")
	}

	// × docks it.
	pullOut(380, 320)
	if err := tt.Click("Dock release-checklist"); err != nil {
		t.Fatal(err)
	}
	pump("the × dock", func() bool { tt.Advance(50e6); tt.Frame(); return fl.cards["rr-note"] == nil })

	// ⤢ opens it in full.
	pullOut(380, 320)
	if err := tt.Click("Open release-checklist in full"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if s.item != "rr-note" {
		t.Fatalf("⤢ did not open the note in full (item %q)", s.item)
	}
	s.openItem("")
	s.openFull("rr-planner")
	pump("the transcript again", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()

	// Leaving the agent's full view puts every float back.
	pullOut(380, 320)
	s.openFull("")
	tt.Frame()
	if len(fl.cards) != 0 {
		t.Errorf("floats outlived the full view: %v", fl.order)
	}
}
