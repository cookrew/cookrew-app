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
	itemClose, ok := tt.Find("Close Release notes")
	if !ok {
		t.Fatalf("no close key on the page's head: %q", tt.Texts())
	}
	if itemClose != agentClose {
		t.Fatalf("the window keys moved between the cards: agent %v, artifact %v", agentClose, itemClose)
	}
	for _, label := range []string{"Pin Release notes", "Full screen", "More for Release notes", "Expand"} {
		if !onRow(tt, label, itemClose.Y) {
			t.Fatalf("no %q on the page's toolbar row (y %v)", label, itemClose.Y)
		}
	}
	if err := tt.Click("More for Release notes"); err != nil {
		t.Fatal(err)
	}
	settle()
	if !s.moreOpen {
		t.Fatal("the page's ⋯ opened no menu")
	}
	if _, ok := tt.Find("Remove artifact"); !ok {
		t.Fatal("the ⋯ menu has no Remove for the artifact")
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
