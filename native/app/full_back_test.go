package app

import "testing"

// THE SHELF'S ARTIFACT COMES BACK TO THE AGENTS PAGE (owner 12-12: the shelf already
// says what the artifacts view says; a look from the Agents page must not land there).
// Its card stands on the Agents page itself (owner 12-25): opening it changes no stop.
func TestTheShelfsArtifactReturnsToTheAgentsPage(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	settle(tt)
	if !tt.HasText("SHELF") {
		t.Fatalf("the Agents page has no shelf: %q", tt.Texts())
	}
	shelf := s.shelfOf(s.openWorkspace(), s.chatStations(s.openWorkspace()))
	if len(shelf) == 0 {
		t.Fatal("the fixture's shelf is empty")
	}
	it := shelf[0]
	row := "Open artifact: " + it.t.Title
	if _, ok := tt.Find(row); !ok {
		t.Fatalf("the shelf has no %q: %q", row, tt.Texts())
	}
	if err := tt.Click(row); err != nil {
		t.Fatal(err)
	}
	settle(tt)
	if s.item != it.t.ID || s.stop != StopAgents {
		t.Fatalf("the artifact's card did not open on the Agents page: item %q, stop %v", s.item, s.stop)
	}
	if err := tt.Click("Back to agents"); err != nil {
		t.Fatalf("no way back to the Agents page: %v", err)
	}
	settle(tt)
	if s.item != "" || s.stop != StopAgents {
		t.Fatalf("back left the agent: item %q, stop %v", s.item, s.stop)
	}
	if !tt.HasText("SHELF") {
		t.Fatalf("back did not land on the Agents page: %q", tt.Texts())
	}
	writePNG(t, "../parity/out/back-to-agents.png", tt.Image())
}

// BACK FROM AN AGENT IN FULL RETURNS WHERE IT WAS OPENED FROM (owner 12-12; the renderer's
// zoom/full-return.ts walks the same trail). An artifact's card is no place on that trail
// (owner 12-25): it opens and closes on the Agents page, whichever stop it was asked from.

func TestAnArtifactsCardOpensAndClosesOnTheAgentsPage(t *testing.T) {
	for _, from := range []Stop{StopAgents, StopArtifacts} {
		s, _ := p6Store(t, from)
		ids, _, _ := s.itemDeck()
		if len(ids) == 0 {
			t.Fatal("no artifacts in the fixture")
		}
		s.openItem(ids[0])
		if s.item != ids[0] || s.stop != StopAgents {
			t.Fatalf("from %v: the card stands on %v with item %q, want the Agents page", from, s.stop, s.item)
		}
		s.openItem("")
		if s.item != "" || s.stop != StopAgents {
			t.Fatalf("from %v: closing left item %q on %v, want the Agents page", from, s.item, s.stop)
		}
	}
}

func TestBackFromAnAgentOpenedOnTheArtifactsPageReturnsThere(t *testing.T) {
	s, _ := p6Store(t, StopArtifacts)
	ws := s.openWorkspace()
	if ws == nil || len(ws.Agents) == 0 {
		t.Fatal("no crew in the fixture")
	}
	s.openFull(ws.Agents[0].ID) // a face in the artifacts view's shelf row
	if s.stop != StopAgents {
		s.openFull("")
		t.Fatalf("an agent in full stands on the agents stop, got %v", s.stop)
	}
	s.openFull("")
	if s.full != "" {
		t.Fatalf("the agent stayed in full (%q)", s.full)
	}
	if s.stop != StopArtifacts {
		t.Fatalf("back landed on %v, not the artifacts page it was opened from", s.stop)
	}
}

// A card that stands over the conversation (a phone, a narrow desk, the stage before the merged
// dock) gives way to an agent asked for, or the agent would not show; leaving the agent shows
// the page, and the card does not come back by itself. Beside the conversation the two stand
// together (artifact_pane_test.go).
func TestAnAgentAskedForTakesTheStageFromACardStandingAlone(t *testing.T) {
	s, _ := p6Store(t, StopAgents)
	ws := s.openWorkspace()
	ids, _, _ := s.itemDeck()
	if ws == nil || len(ws.Agents) == 0 || len(ids) == 0 {
		t.Fatal("the fixture has no crew or artifacts")
	}
	agentID, itemID := ws.Agents[0].ID, ids[0]

	s.openItem(itemID)
	if !s.itemAlone() {
		t.Fatal("this stage has no room beside the conversation: the card stands alone")
	}
	s.openFull(agentID)
	if s.item != "" || s.full != agentID || s.stop != StopAgents {
		t.Fatalf("the agent did not take the stage: item %q, full %q, stop %v", s.item, s.full, s.stop)
	}
	s.openFull("")
	if s.full != "" || s.item != "" || s.stop != StopAgents {
		t.Fatalf("back from the agent: item %q, full %q, stop %v", s.item, s.full, s.stop)
	}

	// The other way round the agent stays under the card, and shows again as the card closes.
	s.openFull(agentID)
	s.openItem(itemID)
	if s.full != agentID || s.item != itemID {
		t.Fatalf("a card opened from an agent closed it: item %q, full %q", s.item, s.full)
	}
	s.openItem("")
	if s.full != agentID || s.item != "" {
		t.Fatalf("closing the card did not show the agent again: item %q, full %q", s.item, s.full)
	}
}

func TestArtifactsAddNoStepsToTheWalk(t *testing.T) {
	s, _ := p6Store(t, StopAgents)
	ws := s.openWorkspace()
	ids, _, _ := s.itemDeck()
	if len(ids) < 2 || ws == nil || len(ws.Agents) < 2 {
		t.Skip("the fixture has one artifact, or one agent")
	}
	s.openItem(ids[0])
	s.openItem(ids[1]) // the pager
	if len(s.trail) != 0 {
		t.Fatalf("an artifact's card added steps: %d", len(s.trail))
	}
	s.openItem("")

	// Agents paged in full are one step, however many were passed.
	s.openFull(ws.Agents[0].ID)
	s.openFull(ws.Agents[1].ID) // the pager
	if len(s.trail) != 1 {
		t.Fatalf("paging agents: %d steps, want 1", len(s.trail))
	}
	s.openFull("")
	if s.full != "" || s.stop != StopAgents || len(s.trail) != 0 {
		t.Fatalf("back: full %q, stop %v, %d steps", s.full, s.stop, len(s.trail))
	}
}

func TestAStopIsANewWalk(t *testing.T) {
	s, _ := p6Store(t, StopAgents)
	ws := s.openWorkspace()
	ids, _, _ := s.itemDeck()
	if len(ids) == 0 || ws == nil || len(ws.Agents) == 0 {
		t.Fatal("the fixture has no crew or artifacts")
	}
	s.openFull(ws.Agents[0].ID)
	if len(s.trail) == 0 {
		t.Fatal("opening an agent kept no step")
	}
	s.openItem(ids[0])
	s.goStop(StopArtifacts) // a crumb, not a way back
	if s.item != "" || s.full != "" || len(s.trail) != 0 {
		t.Fatalf("a stop left the walk behind: item %q, full %q, %d steps", s.item, s.full, len(s.trail))
	}
}
