package app

import "testing"

// THE SHELF'S ARTIFACT COMES BACK TO THE AGENTS PAGE (owner 12-12: the shelf already
// says what the artifacts view says; a look from the Agents page must not land there).
func TestTheShelfsArtifactReturnsToTheAgentsPage(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.chatForce = true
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
	if s.item != it.t.ID || s.stop != StopArtifacts {
		t.Fatalf("the artifact did not open in full: item %q, stop %v", s.item, s.stop)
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

// BACK FROM A FULL VIEW RETURNS WHERE IT WAS OPENED FROM (owner 12-12: an artifact
// tapped in the Active Agents page's Shelf used to drop the owner into the artifacts
// view on its way back; the renderer's zoom/full-return.ts walks the same trail).

func TestBackFromTheShelvesArtifactReturnsToTheAgentsPage(t *testing.T) {
	s, _ := p6Store(t, StopAgents)
	ids, _, _ := s.itemDeck()
	if len(ids) == 0 {
		t.Fatal("no artifacts in the fixture")
	}
	s.openItem(ids[0]) // the Shelf's row: the Active Agents page under it
	if s.stop != StopArtifacts {
		s.openItem("")
		t.Fatalf("an artifact in full stands on the artifacts stop, got %v", s.stop)
	}
	s.openItem("")
	if s.item != "" {
		t.Fatalf("the artifact stayed in full (%q)", s.item)
	}
	if s.stop != StopAgents {
		t.Fatalf("back landed on %v, not the Active Agents page", s.stop)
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

func TestFullViewsUnwindBothWays(t *testing.T) {
	s, _ := p6Store(t, StopArtifacts)
	ws := s.openWorkspace()
	ids, _, _ := s.itemDeck()
	if ws == nil || len(ws.Agents) == 0 || len(ids) == 0 {
		t.Fatal("the fixture has no crew or artifacts")
	}
	agentID, itemID := ws.Agents[0].ID, ids[0]

	s.openItem(itemID)  // the artifacts page
	s.openFull(agentID) // one of its owners
	if s.item != "" || s.full != agentID || s.stop != StopAgents {
		t.Fatalf("the owner took the page: item %q, full %q, stop %v", s.item, s.full, s.stop)
	}
	s.openFull("") // back to the artifact
	if s.full != "" || s.item != itemID || s.stop != StopArtifacts {
		t.Fatalf("back from the owner: item %q, full %q, stop %v", s.item, s.full, s.stop)
	}
	s.openItem("") // back to the artifacts page it started on
	if s.item != "" || s.stop != StopArtifacts {
		t.Fatalf("back from the artifact: item %q, stop %v", s.item, s.stop)
	}
}

func TestPagingArtifactsAddsNoStepsToTheWalk(t *testing.T) {
	s, _ := p6Store(t, StopAgents)
	ids, _, _ := s.itemDeck()
	if len(ids) < 2 {
		t.Skip("the fixture has one artifact")
	}
	s.openItem(ids[0])
	s.openItem(ids[1]) // the pager
	if len(s.trail) != 1 {
		t.Fatalf("paging added steps: %d", len(s.trail))
	}
	s.openItem("")
	if s.stop != StopAgents {
		t.Fatalf("back landed on %v, not where the deck was opened", s.stop)
	}
}

func TestAStopIsANewWalk(t *testing.T) {
	s, _ := p6Store(t, StopAgents)
	ids, _, _ := s.itemDeck()
	if len(ids) == 0 {
		t.Fatal("no artifacts in the fixture")
	}
	s.openItem(ids[0])
	if len(s.trail) == 0 {
		t.Fatal("opening an artifact kept no step")
	}
	s.goStop(StopArtifacts) // a crumb, not a way back
	if s.item != "" || len(s.trail) != 0 {
		t.Fatalf("a stop left the walk behind: item %q, %d steps", s.item, len(s.trail))
	}
}
