package app

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func benchIDs(agents []FleetAgent) []string {
	out := []string{}
	for _, a := range agents {
		out = append(out, a.ID)
	}
	return out
}

// Owner 12-25: the Bench is every agent, the last to speak first, whatever its state; one that
// waits is listed once, one that never spoke comes last.
func TestBenchOrdersEveryAgentByItsLastMessage(t *testing.T) {
	agent := func(id, phase string, said float64) FleetAgent {
		a := FleetAgent{ID: id, Name: id, Phase: phase}
		if said > 0 {
			a.SaidAt = &said
		}
		return a
	}
	began := 900.0
	s := &Store{Activity: map[string]Activity{"working": {Phase: "thinking", TurnStartedAt: &began}}}
	waiting := agent("waiting", "waiting", 300)
	got := s.benchOf(chatStations{
		waiting: []FleetAgent{waiting},
		feed:    []FleetAgent{waiting, agent("working", "thinking", 100)},
		bench:   []FleetAgent{agent("never", "idle", 0), agent("rested", "idle", 200), agent("away", "offline", 500)},
	})
	if want := []string{"working", "away", "waiting", "rested", "never"}; !slices.Equal(benchIDs(got), want) {
		t.Fatalf("bench order = %v, want %v", benchIDs(got), want)
	}
	// An older machine does not say when: a resting agent's phase began when its last turn ended.
	since := 700.0
	if at := s.saidAt(FleetAgent{ID: "old", Phase: "idle", Turns: 2, PhaseSince: &since}); at != 700 {
		t.Fatalf("an older machine's agent last spoke at %v, want 700", at)
	}
}

// Its row reads as an IM's chat: what was last said, and by whom when that is a prompt.
func TestBenchLineIsTheLastMessage(t *testing.T) {
	ws := &FleetWorkspace{ID: "w", Agents: []FleetAgent{{ID: "lead", Name: "Lead"}, {ID: "a", Name: "A"}}}
	old := "The **old** reply"
	for name, tc := range map[string]struct {
		phase string
		act   *Activity
		want  string
	}{
		"at rest: its reply, no markdown":  {"idle", nil, "The old reply"},
		"asked, silent so far: the prompt": {"thinking", &Activity{Phase: "thinking", Prompt: ptr("fix the\nlogin")}, "You: fix the login"},
		"an agent's ask names it":          {"thinking", &Activity{Phase: "thinking", Prompt: ptr("[from: Elsewhere] check it")}, "Elsewhere: check it"},
		"talking: what it says":            {"thinking", &Activity{Phase: "thinking", Prompt: ptr("fix"), Glance: &Glance{Message: ptr("x")}}, "The old reply"},
		"a background notice is no prompt": {"thinking", &Activity{Phase: "thinking", Prompt: ptr("<task-notification>x")}, "The old reply"},
	} {
		s := &Store{Activity: map[string]Activity{}}
		if tc.act != nil {
			s.Activity["a"] = *tc.act
		}
		if got := s.benchLine(ws, FleetAgent{ID: "a", Name: "A", Phase: tc.phase, Reply: &old}); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}

// The transcript's last message, as the machine sends it, is what a row says: at rest over the
// board's older reply, in a turn until its screen speaks; a prompt names who sent it.
func TestBenchLineReadsTheTranscript(t *testing.T) {
	ws := &FleetWorkspace{ID: "w", Agents: []FleetAgent{{ID: "lead", Name: "Lead"}}}
	old, began, before, after := "Days old", 500.0, 400.0, 600.0
	turn := map[string]Activity{"a": {Phase: "thinking", Prompt: ptr("the new ask"), TurnStartedAt: &began}}
	for name, tc := range map[string]struct {
		a    FleetAgent
		act  map[string]Activity
		want string
	}{
		"at rest":                {FleetAgent{Phase: "idle", Reply: &old, Said: "**Done**, pushed.", SaidAt: &after}, nil, "Done, pushed."},
		"an unanswered ask":      {FleetAgent{Phase: "thinking", Said: "[from: Lead] look at it", SaidBy: "prompt", SaidAt: &after}, nil, "Lead: look at it"},
		"asked, not read since":  {FleetAgent{Phase: "thinking", Said: "the last answer", SaidAt: &before}, turn, "You: the new ask"},
		"spoke within this turn": {FleetAgent{Phase: "thinking", Said: "Looking at it", SaidAt: &after}, turn, "Looking at it"},
		"an older machine":       {FleetAgent{Phase: "idle", Reply: &old}, nil, "Days old"},
	} {
		tc.a.ID = "a"
		if got := (&Store{Activity: tc.act}).benchLine(ws, tc.a); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}

// Drawn, desk and phone: every agent has a row, newest on top, with its last message and its time.
func TestBenchDrawsLastMessageAndTime(t *testing.T) {
	for _, look := range []struct {
		w    int
		flat bool
	}{{1180, false}, {390, false}, {1180, true}, {390, true}} {
		w := look.w
		if look.flat {
			sorbetOn(t)
		}
		s := chatFeedStore()
		s.shell.chatTour = "done"
		now := time.Now().UnixMilli()
		ws := &s.Machines[0].Snapshot.Workspaces[0]
		ws.Agents = ws.Agents[:6]
		for i := range ws.Agents {
			at := float64(now - int64(60-10*i)*60_000 - 5_000) // Agent 5 spoke last, 10 minutes ago
			ws.Agents[i].SaidAt = &at
		}
		if w == 390 {
			s.chatSheet = "bench"
		}
		tt := ui.NewTester(s.View, w, 900)
		tt.Frame()
		tt.Frame()
		rows := sideRows(tt, "Open Agent ", s.chatSideWidth(1180)+200)
		last := float32(-1)
		for i := 5; i >= 0; i-- {
			name := "Open Agent " + itoa(i) + ", "
			at := slices.IndexFunc(tt.AccessAll(), func(n ui.AccessInfo) bool { return strings.HasPrefix(n.Name, name) })
			if at < 0 {
				t.Fatalf("w %d: no row for agent %d: %v", w, i, rows)
			}
			n := tt.AccessAll()[at]
			if !slices.ContainsFunc(tt.Texts(), func(x string) bool { return strings.HasPrefix(x, "Reply "+itoa(i)+": the pass is green") }) {
				t.Errorf("w %d: the row does not say its last message: %q", w, tt.Texts())
			}
			if n.Bounds.Y <= last {
				t.Errorf("w %d: agent %d stands above one that spoke after it", w, i)
			}
			last = n.Bounds.Y
		}
		if !slices.Contains(tt.Texts(), "10m") {
			t.Errorf("w %d: no time on the rows: %q", w, tt.Texts())
		}
		shelfShot(tt, "bench-recent-"+map[bool]string{true: "flat", false: "ink"}[look.flat]+"-"+itoa(w)+".png")
	}
}

// Owner 12-25: the Shelf stands by the last change or the last look, whichever is later; an old
// change found for the order is no news for the capsule.
func TestShelfTouchedByChangeOrLook(t *testing.T) {
	s := &Store{}
	s.touchFold([]m17LogEvent{
		{Type: "note.updated", EntityID: "edited", Actor: "user", Timestamp: 100},
		{Type: "browser.navigated", EntityID: "looked", Actor: "agent", Timestamp: 50},
		{Type: "hitl.read", EntityID: "looked", Actor: "user", Timestamp: 200},
		{Type: "terminal.renamed", EntityID: "other", Timestamp: 900},
	})
	if s.touchedAt("edited") != 100 || s.touchedAt("looked") != 200 || s.touchedAt("other") != 0 {
		t.Fatalf("touched: edited %v looked %v other %v", s.touchedAt("edited"), s.touchedAt("looked"), s.touchedAt("other"))
	}
	if n := len(s.m17art().entries); n != 0 {
		t.Fatalf("%d of the order's rows became news", n)
	}
	s.itemViewed("edited")
	if s.touchedAt("edited") <= s.touchedAt("looked") {
		t.Fatal("a look did not bring the artifact up")
	}
	// The look reads what was known, not a change still to come.
	if at := hitlItemSeenAt(s.m17art().hitl, "edited"); at > 0 {
		t.Fatalf("the look read changes up to %v, none were known", at)
	}
}
