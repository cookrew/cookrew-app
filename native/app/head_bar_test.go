package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// Owner 12-16 (the keys were still scattered): both cards' heads carry one toolbar at the right — the
// view's actions in one pill, the window's keys in the other. Owner 12-25: the two cards are one
// window, and stand side by side: both heads on one row, each toolbar at its own card's right,
// the window's keys spaced alike.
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
	line, ok := tt.Find("Resize the artifact card")
	if !ok {
		t.Fatalf("the artifact's card does not stand beside the agent's: %q", tt.Texts())
	}
	// What the artifact's card shows: everything right of the line between the two.
	onCard := func(label string) (ui.Rect, bool) {
		for _, n := range tt.AccessAll() {
			if n.Name == label && n.Bounds.X > line.X {
				return n.Bounds, true
			}
		}
		return ui.Rect{}, false
	}
	agentClose, _ = tt.Find("Close " + a.Name) // the agent's card is narrower beside the artifact's
	agentBack, ok := tt.Find("Back to " + s.fullBackWord())
	if !ok || agentClose.X >= line.X {
		t.Fatalf("the agent's card lost its keys beside the artifact's: ‹ %v %v, × %v", agentBack, ok, agentClose)
	}
	// Owner 12-20: the artifact's head is four keys and nothing else: its pin, then the window's
	// keys where the agent's stand: back, full screen, remove.
	order := []string{"Pin Release notes", "Back to " + s.itemBackWord(), "Full screen", "Remove Release notes"}
	at := map[string]ui.Rect{}
	var x float32 = -1
	for _, label := range order {
		r, ok := onCard(label)
		if !ok || r.Y != agentClose.Y || r.X <= x {
			t.Fatalf("%q not on the toolbar row after the key before it: %v %v (row y %v)", label, r, ok, agentClose.Y)
		}
		at[label], x = r, r.X
	}
	if own, agents := at[order[3]].X-at[order[1]].X, agentClose.X-agentBack.X; own != agents {
		t.Errorf("the artifact's window keys are not spaced as the agent's: ‹ to × %v vs %v", own, agents)
	}
	for _, gone := range []string{"New tab", "Expand", "Close Release notes", "More for Release notes", "Open in your browser", "Used by Checker", "2 tabs"} {
		if _, ok := onCard(gone); ok {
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
