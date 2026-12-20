package app

import "testing"

func aheadWorld(phase string) (*Store, FleetAgent) {
	since := 1000.0
	a := FleetAgent{ID: "a1", Name: "Cook", Phase: phase, PhaseSince: &since}
	s := &Store{}
	s.Machines = []Machine{{ID: "this-desktop", Local: true, Online: true, Snapshot: &FleetSnapshot{
		Workspaces: []FleetWorkspace{{ID: "w1", Agents: []FleetAgent{a}}},
	}}}
	reply := "old reply"
	s.Activity = map[string]Activity{"a1": {TerminalID: "a1", Agent: true, Phase: phase, Reply: &reply, TurnCount: 3}}
	return s, a
}

func aheadPrompts(s *Store) []string {
	var out []string
	if h := s.slips.heard["a1"]; h != nil {
		for _, p := range h.prompts {
			out = append(out, p.text)
		}
	}
	return out
}

// Owner 12-20 (UIUX先动): words sent to a resting agent put it to work on this screen at once,
// with the prompt in its round, before its machine reports anything.
func TestAheadTurnShowsAtOnce(t *testing.T) {
	s, _ := aheadWorld("idle")
	s.aheadStart("a1", "fix the bug")
	row := s.aheadRow("a1")
	if row.Phase != "thinking" || s.statusOf(*row) != "working" {
		t.Fatalf("the row reads %q / %q, want it working at once", row.Phase, s.statusOf(*row))
	}
	act := s.Activity["a1"]
	if act.Phase != "thinking" || act.Prompt == nil || *act.Prompt != "fix the bug" || act.Reply != nil {
		t.Fatalf("the activity drawn ahead is %+v", act)
	}
	if got := aheadPrompts(s); len(got) != 1 || got[0] != "fix the bug" {
		t.Fatalf("the round heard %q, want the prompt just sent", got)
	}
	lanes := s.chatStations(&s.localMachine().Snapshot.Workspaces[0])
	if len(lanes.feed) != 1 || len(lanes.bench) != 0 {
		t.Fatalf("feed %d bench %d, want the agent in the feed", len(lanes.feed), len(lanes.bench))
	}
}

// The machine's own report takes the place of what was drawn: one prompt, not two.
func TestAheadTurnConfirmed(t *testing.T) {
	s, _ := aheadWorld("replied")
	s.aheadStart("a1", "fix the bug")
	// A late report of the rest it is ahead of changes nothing on screen.
	reply := "old reply"
	if !s.aheadReport(Activity{TerminalID: "a1", Agent: true, Phase: "replied", Reply: &reply, TurnCount: 3}) {
		t.Fatal("a report of the old rest was not held back")
	}
	if s.Activity["a1"].Phase != "thinking" {
		t.Fatal("the old rest was drawn over the turn ahead")
	}
	// The feed writes the row at rest again (a delta of something else): still working.
	since := 1000.0
	row := s.aheadRow("a1")
	row.Phase, row.PhaseSince = "replied", &since
	s.aheadFleet()
	if s.aheadRow("a1").Phase != "thinking" {
		t.Fatal("a feed delta took the turn ahead off")
	}
	// The machine reports the turn: its words, its start.
	prompt, start := "fix the bug\n— signed", float64(1e15)
	real := Activity{TerminalID: "a1", Agent: true, Phase: "thinking", Prompt: &prompt, TurnStartedAt: &start, TurnCount: 4}
	if s.aheadReport(real) {
		t.Fatal("the machine's own report was held back")
	}
	s.slipHeardActivity(real)
	s.putActivity(real)
	if len(s.ahead) != 0 {
		t.Fatal("the turn ahead outlived its confirmation")
	}
	if got := aheadPrompts(s); len(got) != 1 || got[0] != prompt {
		t.Fatalf("the round holds %q, want only the machine's prompt", got)
	}
	if s.aheadRow("a1").Phase != "thinking" {
		t.Fatal("the row fell back to rest between the report and the feed")
	}
}

// An Enter that never went, or a machine that never starts the turn: everything goes back.
func TestAheadTurnRollsBack(t *testing.T) {
	s, a := aheadWorld("idle")
	s.aheadStart("a1", "fix the bug")
	s.aheadOff("a1", true)
	row := s.aheadRow("a1")
	if row.Phase != "idle" || row.PhaseSince == nil || *row.PhaseSince != *a.PhaseSince {
		t.Fatalf("the row is %q after the rollback", row.Phase)
	}
	if act := s.Activity["a1"]; act.Phase != "idle" || act.Reply == nil {
		t.Fatalf("the activity is %+v after the rollback", act)
	}
	if got := aheadPrompts(s); len(got) != 0 {
		t.Fatalf("the round still holds %q", got)
	}

	// A turn over before it was seen working: the machine's rest stands, not the turn ahead.
	s.aheadStart("a1", "hello")
	since := 5e14
	row = s.aheadRow("a1")
	row.Phase, row.PhaseSince = "replied", &since
	s.aheadFleet()
	if got := s.aheadRow("a1"); got.Phase != "replied" || len(s.ahead) != 0 {
		t.Fatalf("the row is %q with %d ahead, want the machine's replied", got.Phase, len(s.ahead))
	}
}

// Nothing is drawn ahead for an agent at work, a command, or a room member's box.
func TestAheadTurnOnlyFromRest(t *testing.T) {
	s, _ := aheadWorld("thinking")
	s.aheadStart("a1", "more")
	if len(s.ahead) != 0 {
		t.Fatal("a working agent got a turn ahead")
	}
	s, _ = aheadWorld("idle")
	s.aheadStart("a1", "/clear")
	if len(s.ahead) != 0 {
		t.Fatal("a command got a turn ahead")
	}
}
