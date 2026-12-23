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

func railTarget(t *testing.T, tt *ui.Tester, label string) ui.Rect {
	t.Helper()
	r, ok := tt.Find(label)
	if !ok {
		t.Fatalf("no %q in the rail: %q", label, tt.Texts())
	}
	return r
}

func TestPinnedCards(t *testing.T) {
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
}
