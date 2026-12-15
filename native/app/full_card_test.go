package app

import "testing"

// The owner's 12-15 ask: an artifact in full and an agent in full are one card. On a desk
// with the merged dock the artifact's head carries the agent's keys, back and close, in the
// same pill; × closes the view and removes nothing; removing is the ⋯ menu's, as retiring is.
func TestArtifactAndAgentShareTheCardsKeys(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 1180)

	s.openItem("rr-note")
	settle()
	if _, ok := tt.Find("Back to artifacts"); ok {
		t.Fatal("the artifact still has its own floating back pill")
	}
	if _, ok := tt.Find("Remove release-checklist"); ok {
		t.Fatal("the artifact's head still deletes with its ×")
	}
	for _, label := range []string{"Close release-checklist"} {
		if _, ok := tt.Find(label); !ok {
			t.Fatalf("no %q key on the artifact's head", label)
		}
	}
	if !findPrefix(tt, "Back to ") {
		t.Fatal("no back key on the artifact's head")
	}

	// ⋯ holds Remove artifact, as it holds Retire agent.
	s.moreOpen = true
	settle()
	if _, ok := tt.Find("Remove artifact"); !ok {
		t.Fatal("the ⋯ menu offers no Remove for the artifact in full")
	}
	s.moreOpen = false
	settle()

	if err := tt.Click("Close release-checklist"); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.item != "" || s.closing != "" || s.stop != StopAgents {
		t.Fatalf("× must close the view and remove nothing: item %q, closing %q, stop %v", s.item, s.closing, s.stop)
	}

	// The agent's sheet has the same pill, the same keys.
	a := s.openWorkspace().Agents[0]
	s.openFull(a.ID)
	settle()
	if _, ok := tt.Find("Close " + a.Name); !ok {
		t.Fatalf("no close key on the agent's head: %q", tt.Texts())
	}
}

// The item deck's arrows stop at its ends, faded, as the agents' do: no wrap.
func TestItemPagerStopsAtTheEnds(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 1180)
	ids, _, _ := s.itemDeck()
	if len(ids) < 2 {
		t.Skip("the fixture has one artifact")
	}
	s.openItem(ids[0])
	settle()
	if err := tt.Click("Previous"); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.item != ids[0] {
		t.Fatalf("Previous at the first artifact went to %q", s.item)
	}
	if err := tt.Click("Next"); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.item != ids[1] {
		t.Fatalf("Next went to %q, want %q", s.item, ids[1])
	}
}
