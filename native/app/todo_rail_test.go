package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

func pinCard(t *testing.T, s *Store, id string) {
	t.Helper()
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].ID == id {
			s.Workspace.Nodes[i].Pinned = true
			return
		}
	}
	t.Fatalf("no card %s", id)
}

func TestPinnedRailControlsAcceptKeyboardInShortSection(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-note")
	const width, height = 520, 45
	tt := ui.NewTester(func(c *ui.Context) {
		s.todoRail(c, InkOf("ink", false), 0, width, height)
	}, width, height)
	tt.Frame()

	const expand, unpin = "Open release-checklist in full", "Unpin release-checklist"
	for _, action := range []string{expand, unpin} {
		button, ok := tt.AccessByRole(ui.RoleButton, action)
		if !ok || !button.Focusable || button.Bounds.H < 24 {
			t.Fatalf("%q lacks a full-sized focusable button: %+v", action, button)
		}
		tt.Key(0, ui.KeyTab)
		if !tt.Focused(action) {
			t.Fatalf("Tab did not focus %q", action)
		}
	}
	tt.Key(ui.Shift, ui.KeyTab)
	tt.Key(0, ui.KeyEnter)
	if s.item != "rr-note" {
		t.Fatalf("Enter opened %q", s.item)
	}
	tt.Key(0, ui.KeyTab)
	tt.Key(0, ui.KeySpace)
	if s.itemCard("rr-note").Pinned {
		t.Fatal("Space did not unpin the note")
	}
}

func railTarget(t *testing.T, tt *ui.Tester, label string) ui.Rect {
	t.Helper()
	r, ok := tt.Find(label)
	if !ok {
		t.Fatalf("no %q in the rail: %q", label, tt.Texts())
	}
	return r
}

func TestPinnedCardsAndTheirCells(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	if got := s.pinnedCards(); len(got) != 0 {
		t.Fatalf("pinned with nothing pinned: %v", got)
	}
	pinCard(t, s, "rr-screen")
	pinCard(t, s, "rr-browser")
	got := s.pinnedCards()
	if len(got) != 2 || got[0].ID != "rr-browser" || got[1].ID != "rr-screen" {
		t.Fatalf("pinned %v", got)
	}
	cells := railGrid(got, 2, 500, 800)
	if len(cells) != 2 || cells[1].card.ID != "rr-screen" || cells[1].x != 250 || cells[1].y != 0 || cells[1].h != 800 {
		t.Fatalf("cells %+v", cells)
	}
	if railGrid(nil, 2, 500, 800) != nil {
		t.Fatal("cells with nothing pinned")
	}
}

// railUp: the rail's head stands (its unpin), whatever is pinned.
func railUp(tt *ui.Tester) bool {
	for _, s := range tt.Texts() {
		if len(s) > 6 && s[:6] == "Unpin " {
			return true
		}
	}
	return false
}

// Switching stops must not make the pinned artifact jump, vanish and come
// back: the crew always lays out beside the rail, so a rail drawn only once
// the walk ended left an empty column (owner's recording, 2026-12-06). The
// walk from Workspaces to Agents is a real motion (Artifacts to Agents is a
// cut, where this cannot be seen).
func TestTheRailStandsThroughTheWalkToAgents(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	s.goStop(StopWorkspaces)
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: false})
	tt.Frame()
	tt.Frame()
	s.goStop(StopAgents)
	// Mid-walk, made deterministic: the motion is frozen part-way between the
	// two stops, so this frame is one of the walk's whatever the machine's speed.
	s.m15Aim()
	if s.m15.m == nil {
		t.Fatal("no motion to sample")
	}
	s.m15.m.V = s.m15.m.Target().V - 0.5
	s.m15.freeze = true
	tt.Frame()
	if !s.m15Moving() {
		t.Fatal("the walk is not in flight: this test would not see the bug")
	}
	if !railUp(tt) {
		t.Fatalf("the rail is missing mid-walk: %q", tt.Texts())
	}
}
