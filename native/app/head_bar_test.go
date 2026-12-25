package app

import (
	"strings"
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

// Owner 12-25: beside an artifact's card an agent's card is a narrow one. Its head keeps the
// agent's whole name on a row of its own, the state whole under it with the model's line after
// it, and the look is one segment that a press takes to the next: as the app ships, at its
// first window's size, on each kind of machine the window shows.
func TestAnAgentsHeadBesideAnArtifactKeepsItsName(t *testing.T) {
	asShipped(t)
	const w = firstWindowW
	onEverySource(t, w, func(t *testing.T, sw *sourceWorld) {
		s, tt, settle := sw.s, sw.tt, sw.settle
		setFaceLook(mobileInk(InkOf("ink", false), float32(w)))
		a, b := chatTwoAgents(t, s)
		if s.recordless(&a) {
			a = b
		}
		s.openFull(a.ID)
		settle()
		// The head's words: the name is the tallest words of that name in the frame (the Bench's
		// row and the pager's pip are smaller), the state what is read between it and the
		// model's line. Words cut to fit stand in a narrower box than they do with room.
		headWords := func() (name, state, tune ui.Rect) {
			all := tt.AccessAll()
			at := -1
			for i, n := range all {
				if n.Role == ui.RoleText && n.Name == a.Name && n.Bounds.H > name.H {
					name, at = n.Bounds, i
				}
			}
			if at < 0 {
				t.Fatalf("no name on the agent's head: %q", tt.Texts())
			}
			for _, n := range all[at+1:] {
				if strings.HasPrefix(n.Name, "Model and effort: ") {
					return name, state, n.Bounds
				}
				if n.Role == ui.RoleText && state.W == 0 {
					state = n.Bounds
				}
			}
			t.Fatalf("no model line under the agent's name: %q", tt.Texts())
			return
		}
		aloneName, aloneState, _ := headWords()
		if aloneState.W == 0 {
			t.Fatalf("no state on the agent's head: %q", tt.Texts())
		}
		if _, ok := tt.Find("Show log"); !ok {
			t.Fatalf("an agent's card alone on the desk lost its three looks: %q", tt.Texts())
		}

		s.openItem("rr-note")
		settle()
		shelfShot(tt, "head-narrow-"+fileWord(sw.kind)+".png")
		line, ok := tt.Find("Resize the artifact card")
		if !ok {
			t.Fatalf("the artifact's card does not stand beside the agent's: %q", tt.Texts())
		}
		name, state, tune := headWords()
		if name.W != aloneName.W {
			t.Errorf("the agent's name is cut beside an artifact's card: %v wide, %v alone", name.W, aloneName.W)
		}
		if state.W != aloneState.W {
			t.Errorf("the agent's state is cut beside an artifact's card: %v wide, %v alone", state.W, aloneState.W)
		}
		if state.X+state.W > tune.X {
			t.Errorf("the state runs under the model's line: %v, the line at %v", state, tune)
		}
		look, ok := tt.Find("Showing chat — switch to log")
		if !ok {
			t.Fatalf("no one-segment look on the narrow head: %q", tt.Texts())
		}
		if _, ok := tt.Find("Show log"); ok {
			t.Error("the narrow head still carries the three looks")
		}
		if name.X+name.W > look.X || tune.X+tune.W > look.X {
			t.Errorf("the head's words run under the toolbar: name %v, model's line %v, look %v", name, tune, look)
		}
		closeKey, ok := tt.Find("Close " + a.Name)
		if !ok || closeKey.X+closeKey.W > line.X {
			t.Fatalf("the agent's keys left its card: × %v %v, line %v", closeKey, ok, line)
		}
		must(t, tt.Click("Showing chat — switch to log"))
		settle()
		if s.lookOf(&a) != LookLog {
			t.Fatalf("a press on the look shows %q", s.lookOf(&a))
		}
		if _, ok := tt.Find("Showing log — switch to live"); !ok {
			t.Errorf("the look does not say it shows the log: %q", tt.Texts())
		}
	})
}
