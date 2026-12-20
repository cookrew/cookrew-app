package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// onRow is whether some element named label stands on the row at y (the Shelf names its pins too).
func onRow(tt *ui.Tester, label string, y float32) bool {
	for _, n := range tt.AccessAll() {
		if n.Name == label && n.Bounds.Y == y {
			return true
		}
	}
	return false
}

// Owner 12-16 「按钮还是有点分散」: both full views' heads carry one toolbar at the right — the
// view's actions in one pill, the window's keys in the other — on the same row, in the same
// place, so going from an agent to an artifact moves nothing.
func TestHeadToolbarIsOneRowOnBothCards(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	a, _ := chatTwoAgents(t, s)
	s.openFull(a.ID)
	settle()
	agentClose, ok := tt.Find("Close " + a.Name)
	if !ok {
		t.Fatalf("no close key on the agent's head: %q", tt.Texts())
	}
	agentMore, ok := tt.Find("More for " + a.Name)
	if !ok {
		t.Fatal("no ⋯ in the agent's toolbar")
	}
	if agentMore.Y != agentClose.Y || agentMore.X >= agentClose.X {
		t.Fatalf("⋯ is not on the toolbar's row left of the window keys: ⋯ %v, × %v", agentMore, agentClose)
	}

	shelfShot(tt, "head-agent.png")
	s.openItem("rr-browser")
	settle()
	shelfShot(tt, "head-artifact.png")
	// Owner 12-20: the artifact's head is four keys on the agent's toolbar row, in this order:
	// back, pin, full screen, remove; and nothing else.
	order := []string{"Back to " + s.fullBackWord(), "Pin Release notes", "Full screen", "Remove Release notes"}
	var x float32 = -1
	for _, label := range order {
		var r ui.Rect
		ok := false
		for _, n := range tt.AccessAll() { // the Shelf names its pins too: the one on the toolbar's row
			if n.Name == label && n.Bounds.Y == agentClose.Y {
				r, ok = n.Bounds, true
			}
		}
		if !ok || r.X <= x {
			t.Fatalf("%q not on the toolbar row after the key before it: %v %v (row y %v)", label, r, ok, agentClose.Y)
		}
		x = r.X
	}
	if remove, _ := tt.Find("Remove Release notes"); remove.X != agentClose.X {
		t.Errorf("the artifact's × is not where the agent's stands: %v vs %v", remove, agentClose)
	}
	for _, gone := range []string{"New tab", "Expand", "Close Release notes", "More for Release notes", "Open in your browser", "Used by Checker", "2 tabs"} {
		if _, ok := tt.Find(gone); ok {
			t.Errorf("the artifact still shows %q", gone)
		}
	}
}

// The look is a segmented control on a desk: all three looks in sight, a press on one shows it.
func TestHeadLookSegments(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	a, b := chatTwoAgents(t, s)
	if s.recordless(&a) {
		a = b
	}
	s.openFull(a.ID)
	settle()
	if err := tt.Click("Show log"); err != nil {
		t.Fatalf("no log segment: %v", err)
	}
	settle()
	if s.lookOf(&a) != LookLog {
		t.Fatalf("the log segment shows %q", s.lookOf(&a))
	}
	if _, ok := tt.Find("Showing log"); !ok {
		t.Fatal("the log segment does not say it is showing")
	}
	if err := tt.Click("Show chat"); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.lookOf(&a) != LookChat {
		t.Fatalf("the chat segment shows %q", s.lookOf(&a))
	}
}
