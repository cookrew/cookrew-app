package app

import (
	"fmt"
	"math/rand"
	"slices"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// boardOrderStore is a searched board whose rows tie and cross kinds: offline
// agents that outscore live ones, live ones that tie, an agent found only in
// its history, and notes that match too. It is the mix that made the 12-04
// recording flicker: rows came out of a Go map in a new order every frame and
// a sort across kinds that was not a total order kept a different one.
func boardOrderStore() (*Store, *boardPanel) {
	str := func(v string) *string { return &v }
	b := &boardPanel{query: "keyboard", agents: []source.RosterAgent{
		{ID: "a1", Name: "Ace", Preset: "Claude Code", WorkspaceID: "ws", WorkspaceName: "Main", Active: true, SpawnedAt: 100},
		{ID: "a2", Name: "Bea", Preset: "Claude Code", WorkspaceID: "ws", WorkspaceName: "Main", Active: true, SpawnedAt: 200},
		{ID: "a3", Name: "Cid", Preset: "Alma", Role: "keyboard", WorkspaceID: "ws", WorkspaceName: "Main", SpawnedAt: 300},
		{ID: "a4", Name: "Dot", Preset: "Alma", Role: "keyboard tester", WorkspaceID: "ws", WorkspaceName: "Main", SpawnedAt: 900},
		{ID: "a5", Name: "Eve", Preset: "Alma", Role: "the keyboard", WorkspaceID: "ws", WorkspaceName: "Main", SpawnedAt: 800},
		{ID: "a6", Name: "Fay", Preset: "Codex", WorkspaceID: "ws", WorkspaceName: "Main", SpawnedAt: 700},
		{ID: "a7", Name: "Gus", Preset: "Codex", WorkspaceID: "ws", WorkspaceName: "Main", Active: true, SpawnedAt: 50},
		{ID: "a8", Name: "Hal", Preset: "Codex", WorkspaceID: "ws", WorkspaceName: "Main", SpawnedAt: 60},
	}, hits: map[string]source.BoardTurn{"a6": {TerminalID: "a6", TurnIndex: 3, Snippet: "the keyboard, long ago"}}}
	s := &Store{
		List: WorkspaceList{ActiveID: "ws"},
		Workspace: &Workspace{Nodes: []Card{
			{ID: "n1", Kind: "note", Name: "Scratch", Content: "the keyboard eats keys"},
			{ID: "n2", Kind: "note", Name: "keyboard"},
			{ID: "n3", Kind: "note", Name: "Unrelated", Content: "nothing here"},
		}},
		Activity: map[string]Activity{
			"a1": {TerminalID: "a1", Agent: true, Phase: "replied", Reply: str("fixed the keyboard"), TurnCount: 2, UpdatedAt: 3000},
			"a2": {TerminalID: "a2", Agent: true, Phase: "replied", Reply: str("keyboard is fine"), TurnCount: 4, UpdatedAt: 5000},
			"a7": {TerminalID: "a7", Agent: true, Phase: "replied", Reply: str("a keyboard here"), TurnCount: 1, UpdatedAt: 4000},
		},
		board: b,
	}
	// A crew the size of the recording's (31 agents, 8 notes): Go's sort only
	// leaves insertion sort past 12 rows, which is where the cycle showed.
	for i := range 24 {
		b.agents = append(b.agents, source.RosterAgent{ID: fmt.Sprintf("q%02d", i), Name: fmt.Sprintf("Q%02d", i), Preset: "Alma", Role: "keyboard crew", WorkspaceID: "ws", WorkspaceName: "Main", SpawnedAt: int64(10 + i)})
	}
	for i := range 8 {
		s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: fmt.Sprintf("m%d", i), Kind: "note", Name: fmt.Sprintf("Memo %d", i), Content: "a keyboard memo"})
	}
	return s, b
}

func boardOrderWant() (agents, items []string) {
	agents = []string{"Cid", "Dot", "Eve"}
	for i := 23; i >= 0; i-- {
		agents = append(agents, fmt.Sprintf("Q%02d", i))
	}
	agents = append(agents, "Bea", "Gus", "Ace", "Fay")
	items = []string{"keyboard", "Scratch"}
	for i := range 8 {
		items = append(items, fmt.Sprintf("Memo %d", i))
	}
	return agents, items
}

// liveOf keeps the live agents' names, in the order drawn.
func liveOf(names []string) []string {
	return slices.DeleteFunc(slices.Clone(names), func(n string) bool { return n != "Ace" && n != "Bea" && n != "Gus" })
}

func boardOrderNames(s *Store, b *boardPanel) (agents, items []string) {
	found, elements := s.p7Found(b)
	for _, r := range found {
		agents = append(agents, r.name)
	}
	for _, r := range elements {
		items = append(items, r.name)
	}
	return agents, items
}

// RosterPanel.tsx's order (agent-search.ts + board-sections.ts), the same on every frame:
// score first; a tie keeps the activity ranking (live by last activity, then
// quiet by spawn time); history-only hits after every direct one; notes and
// browsers ranked on their own, never interleaved with agents.
func TestBoardSearchOrderHoldsStill(t *testing.T) {
	s, b := boardOrderStore()
	wantAgents, wantItems := boardOrderWant()
	seen := map[string]int{}
	for range 200 {
		agents, items := boardOrderNames(s, b)
		seen[fmt.Sprint(agents, items)]++
	}
	if len(seen) > 1 {
		t.Errorf("the same search drew %d different orders over 200 frames: %v", len(seen), seen)
	}
	for i := range 200 {
		agents, items := boardOrderNames(s, b)
		if !slices.Equal(agents, wantAgents) || !slices.Equal(items, wantItems) {
			t.Fatalf("frame %d: agents %q items %q, want %q %q", i, agents, items, wantAgents, wantItems)
		}
	}
}

// activity-clock.ts: updatedAt is stamped at serialization and moves on its
// own, so it never reorders the list; a real event (a new reply, a turn) does.
func TestBoardClockMovesOnEventsOnly(t *testing.T) {
	s, b := boardOrderStore()
	now := p7Now
	clock := int64(10_000)
	p7Now = func() int64 { return clock }
	t.Cleanup(func() { p7Now = now })
	if agents, _ := boardOrderNames(s, b); !slices.Equal(liveOf(agents), []string{"Bea", "Gus", "Ace"}) {
		t.Fatalf("seed order %q", agents)
	}
	// A re-serialized activity: the stamp moves, nothing happened.
	ace := s.Activity["a1"]
	ace.UpdatedAt = 9000
	s.Activity = map[string]Activity{"a1": ace, "a2": s.Activity["a2"], "a7": s.Activity["a7"]}
	clock = 11_000
	if agents, _ := boardOrderNames(s, b); !slices.Equal(liveOf(agents), []string{"Bea", "Gus", "Ace"}) {
		t.Fatalf("a bare updatedAt reordered the board: %q", agents)
	}
	// A new reply is an event: Ace leads its tie now.
	reply := "the keyboard again"
	ace.Reply, ace.TurnCount = &reply, 3
	s.Activity = map[string]Activity{"a1": ace, "a2": s.Activity["a2"], "a7": s.Activity["a7"]}
	clock = 12_000
	if agents, _ := boardOrderNames(s, b); !slices.Equal(liveOf(agents), []string{"Ace", "Bea", "Gus"}) {
		t.Fatalf("a new reply did not move Ace up: %q", agents)
	}
}

// The board as the recording had it: active and offline agents on the same
// scores, agents found only in their history, and notes that match too. The
// old sort put this one crew in 4 orders over 100 frames.
func TestBoardSearchOrderHoldsStillOnAMixedCrew(t *testing.T) {
	rng := rand.New(rand.NewSource(0))
	reply := "the keyboard"
	roles := []string{"", "keyboard", "keyboard crew", "x"}
	b := &boardPanel{query: "keyboard", hits: map[string]source.BoardTurn{}}
	s := &Store{List: WorkspaceList{ActiveID: "ws"}, Workspace: &Workspace{}, Activity: map[string]Activity{}, board: b}
	for i := range 31 {
		id := fmt.Sprintf("a%02d", i)
		b.agents = append(b.agents, source.RosterAgent{ID: id, Name: id, WorkspaceID: "ws", Active: rng.Intn(2) == 0, Role: roles[rng.Intn(4)], SpawnedAt: int64(rng.Intn(5))})
		if rng.Intn(3) == 0 {
			s.Activity[id] = Activity{TerminalID: id, Phase: "replied", Reply: &reply, UpdatedAt: float64(rng.Intn(5))}
		}
		if rng.Intn(2) == 0 {
			b.hits[id] = source.BoardTurn{TerminalID: id}
		}
	}
	for i := range 8 {
		s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: fmt.Sprintf("n%d", i), Kind: "note", Name: fmt.Sprintf("n%d", i), Content: "keyboard"})
	}
	seen := map[string]int{}
	var last []p7Row
	for range 200 {
		agents, items := boardOrderNames(s, b)
		seen[fmt.Sprint(agents, items)]++
		last, _ = s.p7Found(b)
	}
	if len(seen) != 1 {
		t.Fatalf("one search drew %d different orders over 200 frames", len(seen))
	}
	// Direct hits by score, then the history-only ones (searchAgents + historical).
	for i := 1; i < len(last); i++ {
		a, z := last[i-1].score, last[i].score
		if z >= 0 && (a < 0 || a < z) {
			t.Fatalf("row %d (%s, %d) under row %d (%s, %d)", i, last[i].name, z, i-1, last[i-1].name, a)
		}
	}
}
