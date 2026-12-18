package app

import "testing"

func TestActiveCardClearsThePinnedRail(t *testing.T) {
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	// The room's board can appear in the rail even without being explicitly pinned.
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "room-board", Kind: "browser", Name: "Room board", URL: "http://localhost/d/room"})
	ws := s.railWorkspace()
	pref := s.railPrefOf(ws)
	pref.Width = 520
	pref.Folded = false
	s.holdRailPref(ws, pref)

	for _, width := range []int{1280, 800} {
		tt.SetSize(width, 760)
		atRest(t, s, tt)
		hero := pdFind(t, tt, heroLabel(tt))
		grip := pdFind(t, tt, "Resize the pinned rail")
		bench := pdFind(t, tt, "Resize bench and shelf width")
		if hero.X+hero.W > grip.X+3 || hero.X > bench.X+3+tiltMargin+1 {
			t.Fatalf("at %dpt the Active card (%+v) must start after the bench (%+v) and end before the rail (%+v)", width, hero, bench, grip)
		}
	}
	grip := pdFind(t, tt, "Resize the pinned rail")
	x, y := grip.X+grip.W/2, grip.Y+grip.H/2
	tt.Press(x, y)
	tt.Frame()
	tt.Release(x, y)
	settle(tt)
	if got := s.railPrefOf(ws).Width; got != pref.Width {
		t.Fatalf("resizing the window or clicking the grip changed the saved panel width: %v", got)
	}
	shot(t, tt, "active-pinned-narrow-desk.png")

	must(t, tt.Click("Fold the pinned rail"))
	settle(tt)
	hero := pdFind(t, tt, heroLabel(tt))
	tab := pdFind(t, tt, "Open the pinned artifacts")
	if hero.X+hero.W > tab.X || hero.W < 200 {
		t.Fatalf("folded rail (%+v) must leave the Active card (%+v) free", tab, hero)
	}
	must(t, tt.Click("Open the pinned artifacts"))
	settle(tt)
	tt.SetSize(1280, 760)
	settle(tt)
	if got := s.rail.pd.panel.w; got != pref.Width {
		t.Fatalf("the pinned panel did not regain its saved width: %v", got)
	}
	shot(t, tt, "active-pinned-desk.png")
}
