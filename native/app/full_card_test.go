package app

import "testing"

// An artifact in full and an agent in full are one card (owner 12-15); on a desk the artifact's
// head is four keys (owner 12-20): back leaves the view, × removes the artifact after the confirm.
func TestArtifactHeadIsFourKeys(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 1180)

	s.openItem("rr-note")
	settle()
	if _, ok := tt.Find("Back to artifacts"); ok {
		t.Fatal("the artifact still has its own floating back pill")
	}
	if !findPrefix(tt, "Back to ") {
		t.Fatal("no back key on the artifact's head")
	}
	for _, label := range []string{"Pin release-checklist", "Full screen", "Remove release-checklist"} {
		if _, ok := tt.Find(label); !ok {
			t.Fatalf("no %q key on the artifact's head", label)
		}
	}
	for _, gone := range []string{"Close release-checklist", "Expand", "More for release-checklist", "Used by Planner"} {
		if _, ok := tt.Find(gone); ok {
			t.Errorf("the artifact's head still has %q", gone)
		}
	}

	if err := tt.Click("Remove release-checklist"); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.closing != "rr-note" {
		t.Fatalf("× did not ask to remove the note: closing %q", s.closing)
	}
	s.closing = ""
	settle()

	// The agent's sheet keeps its own keys.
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
