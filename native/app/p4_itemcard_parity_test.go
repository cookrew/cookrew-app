package app

import (
	"image"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// TestP4ItemCardParity is the bar's item card (BarCards.tsx · BarItemCard →
// pets/ItemPets.tsx · ItemCard) for the fixture's note, changed by an agent a
// moment ago, opened from its face in the bar at the agents stop: the card at
// its own rect in parity/ref/p4-itemcard.png (ref-p4.mjs · itemcard).
func TestP4ItemCardParity(t *testing.T) {
	for _, tc := range []struct {
		name, id, kind, title string
		card                  image.Rectangle
	}{
		{"itemcard", "rr-note", "note", "release-checklist", image.Rect(469, 316, 789, 690)},
		{"itemcardbrowser", "rr-browser", "browser", "Release notes", image.Rect(469, 365, 789, 690)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, settle := p2Store(t)
			s.goStop(StopAgents)
			s.m17art().entries[tc.id] = m17Artifact{ID: tc.id, Kind: tc.kind, Title: tc.title, WorkspaceID: "demo-ws", WorkspaceName: "Release Room",
				At: float64(time.Now().UnixMilli())}
			// The reference's face: the item's thumbnail in the bar, 36×24 at (610.5, 711).
			s.m17BarOpen("item", tc.id, false, rect{610.5, 711, 36, 24}, true)
			s.m17.bar.at = time.Now().Add(time.Hour)
			p4Draw(t, s, settle, tc.name, tc.card)
		})
	}
}

// p4Draw renders the whole window (frames enough for what lays out before it
// stands: the bar's cards measure first) and compares crop with the same
// crop of parity/ref/p4-<name>.png.
func p4Draw(t *testing.T, s *Store, settle func(), name string, crop image.Rectangle) image.Image {
	t.Helper()
	return p4DrawShifted(t, s, settle, name, crop, 0)
}

// p4DrawShifted is p4Draw for a card that stands dy lower than the reference's: its
// look is compared, its place is the drawing's own.
func p4DrawShifted(t *testing.T, s *Store, settle func(), name string, crop image.Rectangle, dy int) image.Image {
	t.Helper()
	view := ui.NewTester(s.View, 1180, 760)
	for i := 0; i < 4; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond * testSlow)
		settle()
	}
	view.Frame()
	got := view.Image()
	p4Compare(t, got, name, "p4-"+name+".png", crop, crop.Add(image.Pt(0, dy)), 4.5, 0.06)
	return got
}
