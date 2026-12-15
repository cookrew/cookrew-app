package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACT CARD, ANYWHERE (owner, 2026-12-04; docs/media-cards-2026-12-04.html P2/P3): an artifact floated
// over the transcript (floatArt: a file opened for the agent); its head moves it, near the sheet's right edge it
// springs away; × docks it, ⤢ opens it in full; leaving the agent's full view puts every float away. Owner 12-15:
// the sheet has no artifacts column, so no thumb is pulled out of one.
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
	pullOut := func() {
		t.Helper()
		if !s.floatArt("rr-planner", "rr-note") {
			t.Fatal("the note did not float for the agent in full")
		}
		tt.Frame()
		tt.Frame()
		if fl.cards["rr-note"] == nil {
			t.Fatalf("no float (floats %v)", fl.order)
		}
	}

	pullOut()
	f := fl.cards["rr-note"]
	if _, ok := tt.Find("Move release-checklist"); !ok {
		t.Fatalf("no float head: %q", tt.Texts())
	}
	// Its head moves it, and let go away from the right edge it stays there.
	x0 := f.x
	hx, hy := centre("Move release-checklist")
	drag(hx, hy, hx-120, hy+40)
	if f = fl.cards["rr-note"]; f == nil || f.x > x0-100 || f.docking {
		t.Fatalf("the head did not move the float, or it docked: %+v", f)
	}
	// Near the right edge: it is hot mid-drag, and let go the card springs away.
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
		t.Errorf("the edge did not light near it (hot %q, right edge %.0f, column %.0f)", fl.hot, f.x+f.w, colX)
	}
	tt.Release(target, hy)
	tt.Frame()
	pump("the snap", func() bool { tt.Advance(50e6); tt.Frame(); return fl.cards["rr-note"] == nil })
	if fl.hot != "" {
		t.Errorf("the edge still lit after the snap: %q", fl.hot)
	}

	// × docks it.
	pullOut()
	if err := tt.Click("Dock release-checklist"); err != nil {
		t.Fatal(err)
	}
	pump("the × dock", func() bool { tt.Advance(50e6); tt.Frame(); return fl.cards["rr-note"] == nil })

	// ⤢ opens it in full.
	pullOut()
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
	pullOut()
	s.openFull("")
	tt.Frame()
	if len(fl.cards) != 0 {
		t.Errorf("floats outlived the full view: %v", fl.order)
	}
}
