package app

import (
	"testing"
	"time"
)

// openBarCard opens Planner's card from the bar, as a tap on its face does, then
// opens the box aimed at Planner. The card alone keeps the bar (dock.go ·
// barCardPins); the box takes the bar's slot once it is opened (the folded face's tap, ⏎).
func openBarCard(r *cardsRig) {
	r.t.Helper()
	r.s.m17BarOpen("agent", "rr-planner", false, rect{}, false)
	r.pump("the bar's card", func() bool {
		// Planner waits on a menu here: its card is the one that carries it (BarWaitCard).
		_, card := r.tt.Find("Planner needs you")
		return card
	})
	r.s.openPrompt()
	r.pump("the box for the card's agent", func() bool {
		_, card := r.tt.Find("Planner needs you")
		_, box := r.tt.Find("Stop prompting Planner")
		return card && box
	})
	// The box rises into the bar's slot over 180 ms (dock.go · dockMotion): measure it at rest.
	r.tt.Advance(200 * time.Millisecond)
}

// Owner 12-07: with the roles rail at the Agents view's left, the box was
// centred on the whole window and its left end ran under the rail.
func TestBoxStandsBetweenTheRails(t *testing.T) {
	r := newCardsRig(t)
	r.see("ROLES")
	if r.s.roleRailShown <= 0 {
		t.Fatal("no roles rail on the Agents view")
	}
	openBarCard(r)
	box, _ := r.tt.Find("Stop prompting Planner")
	if left := float64(r.s.pr.boxX); left < r.s.roleRailShown {
		t.Fatalf("the box starts at %.0f, under the roles rail (%.0f wide)", left, r.s.roleRailShown)
	}
	if box.X < float32(r.s.roleRailShown) {
		t.Fatalf("the box's chip at %.0f is under the roles rail (%.0f wide)", box.X, r.s.roleRailShown)
	}
}

// Owner 12-07: a press anywhere else hides the bar's agent card; it stayed up.
func TestBarCardClosesOnAPressOutside(t *testing.T) {
	r := newCardsRig(t)
	r.see("ROLES")
	openBarCard(r)

	// In the box: it speaks to the card's agent, the card stays.
	in, _ := r.tt.Find("Prompt Planner")
	r.tt.ClickAt(in.X+in.W/2, in.Y+in.H/2)
	r.tt.Frame()
	if r.s.m17.bar == nil {
		t.Fatal("a press in the box closed the card")
	}

	// On the roles rail, left of the crew: it closes.
	r.tt.ClickAt(float32(r.s.roleRailShown)/2, 700)
	r.tt.Frame()
	if r.s.m17.bar != nil {
		t.Fatalf("a press on the roles rail left the card up: %+v", r.s.m17.bar)
	}

	// On the empty stage: it closes too.
	openBarCard(r)
	r.tt.ClickAt(float32(r.s.roleRailShown)+12, 80)
	r.tt.Frame()
	if r.s.m17.bar != nil {
		t.Fatalf("a press on the stage left the card up: %+v", r.s.m17.bar)
	}
}

// Owner 12-07: the box let go of the card's agent (its × here) and spoke to a
// new agent while the card still stood over the bar.
func TestBarCardClosesWhenTheBoxLetsGo(t *testing.T) {
	r := newCardsRig(t)
	openBarCard(r)
	r.click("Stop prompting Planner")
	r.tt.Frame()
	if r.s.m17.bar != nil {
		t.Fatalf("the box let go of Planner, its card stayed: %+v", r.s.m17.bar)
	}
	if to, _ := r.s.promptTo(); to != "" {
		t.Fatalf("the box still speaks to %q", to)
	}
}
