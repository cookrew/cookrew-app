package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

func runStop(t *testing.T, src *m17Fake, stop Stop) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, tt, updates, cancel := runM17(t, src, stop)
	if stop == StopAgents {
		if ws := s.frontWorkspace(); ws != nil {
			s.open = ws.ID
		}
	}
	for i := 0; i < 4; i++ {
		tt.Frame()
		for len(updates) > 0 {
			(<-updates)()
		}
	}
	return s, tt, cancel
}

// nameOf is the agent a spot stands on, by name.
func nameOf(s *Store, p *dvSpot) string {
	if p == nil {
		return ""
	}
	if m := s.localMachine(); m != nil && m.Snapshot != nil {
		for _, ws := range m.Snapshot.Workspaces {
			for _, a := range ws.Agents {
				if a.ID == p.Agent {
					return a.Name
				}
			}
		}
	}
	return p.Agent
}

// The workspaces stop: Tab and → walk every agent, tile by tile in the grid's
// order and in each tile as its row draws them; the agent stood on pops the
// tile's own card with the caret in its reply box; ⇧Tab goes back; Esc closes
// it. Before (0.7.7): no key did anything at this stop.
func TestWorkspacesKeysWalkTheAgents(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runStop(t, src, StopWorkspaces)
	defer cancel()
	ring := append([]dvSpot(nil), s.ak.ring...)
	if len(ring) < 3 {
		t.Fatalf("ring: %+v", ring)
	}
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	tt.Frame()
	p := s.akPicked()
	if p == nil || p.key() != ring[0].key() {
		t.Fatalf("Tab from nowhere: %+v, want %s", p, ring[0].key())
	}
	if tile := s.p6.tiles[p.Workspace]; tile == nil || !tile.agentMode || tile.agent != p.Agent {
		t.Fatalf("the tile did not put the card up: %+v", tile)
	}
	box := "Quick reply to " + nameOf(s, p)
	if !tt.Focused(box) {
		t.Fatalf("the caret is not in %q", box)
	}
	// Tab from inside the box still walks on.
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	tt.Frame()
	if p := s.akPicked(); p == nil || p.key() != ring[1].key() {
		t.Fatalf("Tab from the box: %+v, want %s", p, ring[1].key())
	}
	tt.Key(ui.Shift, ui.KeyTab)
	tt.Frame()
	tt.Frame()
	if p := s.akPicked(); p == nil || p.key() != ring[0].key() {
		t.Fatalf("⇧Tab: %+v", p)
	}
	// Words in the box: the arrows are its own, Tab is still the keys'.
	tt.Type("hi")
	tt.Frame()
	tt.Key(0, ui.KeyRight)
	tt.Frame()
	if p := s.akPicked(); p == nil || p.key() != ring[0].key() {
		t.Fatalf("→ in a box with words walked: %+v", p)
	}
	if got := *s.draftOf(ring[0].Agent); got != "hi" {
		t.Fatalf("the words did not go to the agent's draft: %q", got)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if p := s.akPicked(); p != nil {
		t.Fatalf("Esc left the card up: %+v", p)
	}
	if tile := s.p6.tiles[ring[0].Workspace]; tile.agentMode {
		t.Fatal("Esc left the tile's card up")
	}
}

// ↓ (from the card's empty box) goes to the tile under, at the same place in its row;
// the card it leaves goes down.
func TestWorkspacesKeysGoDownATile(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runStop(t, src, StopWorkspaces)
	defer cancel()
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	tt.Frame()
	from := *s.akPicked()
	fromAt := s.ak.at[from.key()]
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	to := s.akPicked()
	below := false
	for _, r := range s.ak.at {
		below = below || r.Y > fromAt.Y+dvRowSlack
	}
	if !below {
		t.Skip("the fixture's grid has one row: no tile below")
	}
	if to == nil || to.Workspace == from.Workspace || s.ak.at[to.key()].Y <= fromAt.Y {
		t.Fatalf("↓ went to %+v from %+v (at %+v)", to, from, fromAt)
	}
	if s.p6.tiles[from.Workspace].agentMode {
		t.Fatal("the tile left behind kept its card")
	}
}

// The crew: the keys walk the faces as they stand, row by row, and pop the
// crew's own card with the caret in its box; Esc closes it.
func TestCrewKeysWalkTheFaces(t *testing.T) {
	src := newM17Fake(t)
	crowdLocal(src, 6)
	s, tt, cancel := runStop(t, src, StopAgents)
	defer cancel()
	ring := append([]dvSpot(nil), s.ak.ring...)
	if len(ring) < 4 {
		t.Fatalf("ring: %+v", ring)
	}
	// Reading order: never a face above the one before it by more than a row's slack.
	for i := 1; i < len(ring); i++ {
		a, b := s.ak.at[ring[i-1].key()], s.ak.at[ring[i].key()]
		if b.Y+dvRowSlack < a.Y || (b.Y-a.Y <= dvRowSlack && b.X < a.X) {
			t.Fatalf("ring out of reading order at %d: %+v then %+v", i, a, b)
		}
	}
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	tt.Frame()
	if s.card != ring[0].Agent {
		t.Fatalf("Tab: card %q, want %s", s.card, ring[0].Agent)
	}
	if box := "Quick reply to " + nameOf(s, &ring[0]); !tt.Focused(box) {
		t.Fatalf("the caret is not in %q", box)
	}
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	tt.Frame()
	if s.card != ring[1].Agent {
		t.Fatalf("Tab from the box: card %q, want %s", s.card, ring[1].Agent)
	}
	// An empty box: the arrows are the keys'. ↓ goes to a face below.
	before := s.ak.at[ring[1].key()]
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	if s.card == ring[1].Agent {
		t.Fatalf("↓ from an empty box did not move")
	}
	if got := s.ak.at[dvKey(s.localID(), s.card)]; got.Y <= before.Y {
		t.Fatalf("↓ went to a face at %.0f from %.0f", got.Y, before.Y)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.card != "" {
		t.Fatalf("Esc left the card: %q", s.card)
	}
}

// readingOrder groups rows by a sweep, so a slack chain never reorders inconsistently.
func TestReadingOrder(t *testing.T) {
	at := map[string][2]float64{"lead": {0, 0}, "b": {200, 175}, "a": {-200, 176}, "c": {0, 350}, "d": {10, 174}}
	got := readingOrder([]string{"c", "b", "lead", "a", "new", "d"}, func(id string) (float64, float64, bool) {
		p, ok := at[id]
		return p[0], p[1], ok
	})
	want := []string{"lead", "a", "d", "b", "c", "new"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("readingOrder = %v, want %v", got, want)
		}
	}
}

// The tile's card has its quick reply now (WorkspaceTileCard · AgentCard · QuickReply): a press
// in the box types there, it does not open the agent in full as a press on the card does.
func TestTileCardReplyBoxTypes(t *testing.T) {
	src := newM17Fake(t)
	s, tt, cancel := runStop(t, src, StopWorkspaces)
	defer cancel()
	p := s.ak.ring[0]
	name := nameOf(s, &p)
	if err := tt.Click(name); err != nil {
		t.Fatalf("no face %q: %v", name, err)
	}
	tt.Frame()
	if err := tt.Click("Quick reply to " + name); err != nil {
		t.Fatalf("the tile's card has no reply box: %v", err)
	}
	tt.Frame()
	if s.full != "" || s.stop != StopWorkspaces {
		t.Fatalf("a press in the box opened the agent: full %q stop %v", s.full, s.stop)
	}
	tt.Type("go")
	tt.Frame()
	if got := *s.draftOf(p.Agent); got != "go" {
		t.Fatalf("draft %q", got)
	}
	// The face pressed is where the keys go on from.
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	if q := s.akPicked(); q == nil || q.key() != s.ak.ring[1].key() {
		t.Fatalf("Tab after a press: %+v, want %s", q, s.ak.ring[1].key())
	}
}
