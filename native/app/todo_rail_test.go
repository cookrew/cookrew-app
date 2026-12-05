package app

import (
	"os"
	"testing"

	"github.com/egoist/mygo/ui"
)

func pinCard(t *testing.T, s *Store, id string) {
	t.Helper()
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].ID == id {
			s.Workspace.Nodes[i].Pinned = true
			return
		}
	}
	t.Fatalf("no card %s", id)
}

// The Agents view gives its right to the workspace's pinned browser (the TODO
// board), and the crew keeps the rest; with nothing pinned it is as it was.
func TestPinnedCardTakesTheAgentsRail(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	const w, h = 1440, 900
	tt := ui.NewTester(s.View, w, h)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	if railUp(tt) {
		t.Fatalf("a rail with nothing pinned: %q", tt.Texts())
	}
	if !tt.HasText("Planner") {
		t.Fatalf("no crew: %q", tt.Texts())
	}
	if os.Getenv("TODO_RAIL_SHOTS") != "" {
		writePNG(t, "/tmp/todo-rail-shots/1-no-pin.png", tt.Image())
	}

	pinCard(t, s, "rr-browser")
	tt.Frame()
	tt.Frame()
	if !railUp(tt) {
		t.Fatalf("the pinned card has no rail: %q", tt.Texts())
	}
	rw := s.todoRailW(w)
	if rw < todoRailMin || rw > todoRailMax {
		t.Fatalf("rail width %v", rw)
	}
	pin, _ := tt.Find("Unpin Release notes")
	if float64(pin.X) < w-rw {
		t.Errorf("the rail's head at %v, left of the rail's edge %v", pin.X, w-rw)
	}
	// The crew stays, all of it left of the rail.
	for _, name := range []string{"Planner", "Reviewer", "Checker", "Notes"} {
		r, ok := tt.Find(name)
		if !ok {
			t.Fatalf("%s left the crew: %q", name, tt.Texts())
		}
		if float64(r.X+r.W) > w-rw {
			t.Errorf("%s at %v..%v runs under the rail from %v", name, r.X, r.X+r.W, w-rw)
		}
	}
	if os.Getenv("TODO_RAIL_SHOTS") != "" {
		writePNG(t, "/tmp/todo-rail-shots/2-pinned.png", tt.Image())
	}

	// A laptop's window: the rail narrows rather than leave (it vanished whole
	// at 1180 before, the side copy's own window).
	for _, c := range []struct{ w, rw float64 }{{1180, 420}, {1120, 360}, {1300, 520}, {1440, 560}} {
		if got := s.todoRailW(c.w); got != c.rw {
			t.Errorf("at %v the rail is %v wide, want %v", c.w, got, c.rw)
		}
		if got := s.todoRailW(c.w); got > 0 && p6Narrow(c.w-got) {
			t.Errorf("at %v the rail leaves the crew %v", c.w, c.w-got)
		}
	}
	tt.SetSize(1180, 760)
	tt.Frame()
	tt.Frame()
	if !railUp(tt) {
		t.Errorf("no rail in a 1180 pt window: %q", tt.Texts())
	}

	// A window too narrow for both shows the crew alone.
	tt.SetSize(1000, 760)
	tt.Frame()
	if railUp(tt) {
		t.Errorf("a rail that leaves the crew a phone's width: %q", tt.Texts())
	}
}

// Leaving the Agents view ends the rail's stream: nothing else shows it.
func TestLeavingTheAgentsViewEndsTheRailStream(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	if s.cast == nil || s.cast.id != "rr-browser" {
		t.Fatalf("the rail opened no stream: %+v", s.cast)
	}
	s.goStop(StopWorkspaces)
	if s.cast != nil {
		t.Errorf("the rail's stream outlived the view: %+v", s.cast)
	}
}

// What is pinned is listed in one place, in the canvas's order, and laid out in
// another: the first pinned browser takes the whole rail (one live stream at a time).
func TestPinnedCardsAndTheirSections(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	if got := s.pinnedCards(); len(got) != 0 {
		t.Fatalf("pinned with nothing pinned: %v", got)
	}
	pinCard(t, s, "rr-screen")
	pinCard(t, s, "rr-browser")
	got := s.pinnedCards()
	if len(got) != 2 || got[0].ID != "rr-browser" || got[1].ID != "rr-screen" {
		t.Fatalf("pinned %v", got)
	}
	secs := railSections(got, "", 800)
	if len(secs) != 2 || secs[1].card.ID != "rr-browser" || !secs[1].live || secs[1].top+secs[1].h != 800 {
		t.Fatalf("sections %+v", secs)
	}
	if railSections(nil, "", 800) != nil {
		t.Fatal("sections with nothing pinned")
	}
}

// railUp: the rail's head stands (its unpin), whatever is pinned.
func railUp(tt *ui.Tester) bool {
	for _, s := range tt.Texts() {
		if len(s) > 6 && s[:6] == "Unpin " {
			return true
		}
	}
	return false
}
