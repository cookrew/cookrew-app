package app

import "testing"

// A card is found by its id however the canvas changes under the index: cards added, taken
// out, moved, given another id where they stand, or the whole canvas replaced.
func TestCardsAreFoundAsTheCanvasChanges(t *testing.T) {
	s := &Store{}
	if s.itemCard("a") != nil {
		t.Fatal("a card was found with no canvas")
	}
	s.Workspace = &Workspace{Nodes: []Card{{ID: "a", Name: "A"}, {ID: "b", Name: "B"}, {ID: "a", Name: "second A"}}}
	check := func(id, want string) {
		t.Helper()
		got := ""
		if c := s.itemCard(id); c != nil {
			got = c.Name
		}
		if got != want {
			t.Fatalf("card %q is %q, want %q", id, got, want)
		}
	}
	check("a", "A") // the first of two
	check("b", "B")
	check("z", "")
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "c", Name: "C"})
	check("c", "C")
	s.Workspace.Nodes[1].ID = "renamed"
	check("renamed", "B")
	check("b", "")
	s.Workspace.Nodes[0], s.Workspace.Nodes[3] = s.Workspace.Nodes[3], s.Workspace.Nodes[0]
	check("c", "C")
	check("a", "second A")
	s.Workspace.Nodes = s.Workspace.Nodes[:2]
	check("a", "")
	check("c", "C")
	s.Workspace.Nodes = []Card{{ID: "x", Name: "X"}, {ID: "c", Name: "new C"}}
	check("c", "new C")
	check("renamed", "")
	s.Workspace = &Workspace{Nodes: []Card{{ID: "x", Name: "other X"}}}
	check("x", "other X")
	s.Workspace = &Workspace{}
	check("x", "")
	if c := s.itemCard("x"); c != nil {
		t.Fatal("a card was found on an empty canvas")
	}
	shell := FleetAgent{ID: "sh"}
	s.Workspace = &Workspace{Nodes: []Card{{ID: "sh", Kind: "terminal"}, {ID: "cl", Kind: "terminal", Command: "claude"}}}
	if !s.recordless(&shell) || s.recordless(&FleetAgent{ID: "cl"}) || s.recordless(&FleetAgent{ID: "gone"}) {
		t.Fatal("recordless reads the wrong card")
	}
}
