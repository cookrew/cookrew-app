package app

import (
	"encoding/json"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The Agents stop's live agents stand as slips over the crew (crew_slips.go).

func slipsStore(t *testing.T) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, _, pump, cancel := deepStore(t)
	s.slips.force = true
	// The terminals' reports (a waiting agent's menu among them) come after the crew.
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	s.p6.faceAt = func() float64 { return 0 }
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	atRest(t, s, tt)
	return s, tt, cancel
}

// liveAndResting is one live agent of the fixture's crew and one resting one.
func liveAndResting(t *testing.T, s *Store) (FleetAgent, FleetAgent) {
	t.Helper()
	ws := s.openWorkspace()
	var live, idle *FleetAgent
	for i, a := range ws.Agents {
		if s.slipLive(a) && live == nil {
			live = &ws.Agents[i]
		}
		if !s.slipLive(a) && a.Phase != "offline" && idle == nil {
			idle = &ws.Agents[i]
		}
	}
	if live == nil || idle == nil {
		t.Fatalf("the fixture's crew needs a live and a resting agent: %+v", ws.Agents)
	}
	return *live, *idle
}

func hasLabel(tt *ui.Tester, label string) bool {
	_, ok := tt.Find(label)
	return ok
}

// A live agent stands as a slip; the resting and the offline wait at the canvas's top right; a press shows them.
func TestSlipsStandOverTheCrew(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	live, idle := liveAndResting(t, s)
	findFace(t, tt, live.Name)
	if s.slipLive(idle) {
		t.Fatalf("%s rests, yet stands as a slip", idle.Name)
	}
	rest := s.slipRestHere()
	if _, ok := tt.Find(slipRestWord(rest) + ", show them"); len(rest) == 0 || !ok {
		t.Fatalf("no resting row at the canvas's top right: %q", tt.Texts())
	}
	must(t, tt.Click(slipRestWord(rest)+", show them"))
	settle(tt)
	if !s.slips.restOpen {
		t.Fatal("the row did not show them")
	}
}

// The first press on a face opens its slip, the second goes to its full view.
func TestSlipFaceOpensThenGoesFull(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	live, _ := liveAndResting(t, s)
	tt.ClickAt(centre(findFace(t, tt, live.Name)))
	settle(tt)
	if s.slips.open != live.ID || s.full != "" {
		t.Fatalf("after one press: open %q full %q", s.slips.open, s.full)
	}
	if !hasLabel(tt, "Close") && !hasLabel(tt, "Read, and let it rest") {
		t.Fatalf("the open slip has no round end to close it: %q", tt.Texts())
	}
	tt.ClickAt(centre(findFace(t, tt, live.Name)))
	settle(tt)
	if s.full != live.ID {
		t.Fatalf("the second press did not go to the full view: full %q", s.full)
	}
}

// A resting agent opened (from the search's roster) comes up as an open slip; closing it puts it back.
func TestRestingFaceComesUpOpen(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	_, idle := liveAndResting(t, s)
	s.slipFacePress(idle.ID)
	settle(tt)
	if s.slips.open != idle.ID || !s.slipLive(idle) {
		t.Fatalf("the resting agent did not come up: %q", s.slips.open)
	}
	findFace(t, tt, idle.Name)
	s.slipClose()
	settle(tt)
	if s.slips.open != "" || s.slipLive(idle) {
		t.Fatal("closed, the resting agent still stands as a slip")
	}
}

// A prompt sent with cookrew ask names its asker; one far from any ask is the owner's; an
// answer is not an ask.
func TestSlipNamesItsAsker(t *testing.T) {
	s := &Store{}
	now := float64(time.Now().UnixMilli())
	s.heardCableSignal(json.RawMessage(fmt.Sprintf(`{"from":"a","to":"b","kind":"ask","at":%v}`, now)))
	s.heardCableSignal(json.RawMessage(fmt.Sprintf(`{"from":"b","to":"a","kind":"answer","at":%v}`, now)))
	if got := s.askerAt("b", now+2000); got != "a" {
		t.Fatalf("the asker is not named: %q", got)
	}
	if got := s.askerAt("b", now+10*60*1000); got != "" {
		t.Fatalf("a prompt long after the ask is not its: %q", got)
	}
	if got := s.askerAt("a", now); got != "" {
		t.Fatalf("an answer is not an ask: %q", got)
	}
}

// The crew under the slips: the most recently rested first, the offline last.
func TestCrewUnderSlipsMostRecentFirst(t *testing.T) {
	s := &Store{}
	t1, t2, t3 := 1000.0, 3000.0, 2000.0
	ws := &FleetWorkspace{Agents: []FleetAgent{
		{ID: "a", Phase: "idle", PhaseSince: &t1},
		{ID: "b", Phase: "offline", PhaseSince: &t2},
		{ID: "c", Phase: "idle", PhaseSince: &t3},
	}}
	live, rest := s.slipSplit(ws)
	if len(live) != 0 {
		t.Fatalf("no one is live: %v", live)
	}
	got := ""
	for _, a := range rest.Agents {
		got += a.ID
	}
	if got != "cab" {
		t.Fatalf("crew order %q, want cab", got)
	}
}

// TestSlipsShot draws the stop to PNGs when SLIPS_SHOT names a folder (a look, not a check).
func TestSlipsShot(t *testing.T) {
	dir := os.Getenv("SLIPS_SHOT")
	if dir == "" {
		t.Skip("SLIPS_SHOT not set")
	}
	save := func(tt *ui.Tester, name string) {
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	s, tt, cancel := slipsStore(t)
	defer cancel()
	save(tt, "1-closed.png")
	s.slipFacePress(plannerID(t, s))
	settle(tt)
	save(tt, "2-open.png")
	s.slipClose()
	tt.SetSize(390, 800)
	atRest(t, s, tt)
	save(tt, "3-phone.png")
}

// A slip's round is every prompt since the agent last answered one — the owner's, an agent's,
// appended ones — not a background notice, whose turn's reply does not end it; the reply shown is
// the newest (owner 12-09: earlier rounds came along; the newest prompt pushed out the ones still
// being worked on; a notice stood for the prompt).
func TestSlipCarriesTheWholeRound(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "x", Phase: "replied"}
	s.slips.hist = map[string]*slipHist{"x": {at: "replied", records: []source.TurnRecord{
		{Prompt: "an older ask", Reply: "an older answer", StartedAt: 10, EndedAt: 11},
		{Prompt: "ship a preview", Reply: "**Shipped** 0.8.23", StartedAt: 12, EndedAt: 13},
		{Prompt: "show the real prompt", StartedAt: 20},
		{Prompt: "This session is being continued from a previous conversation that ran out of context.", StartedAt: 25},
		{Prompt: "<task-notification><summary>Monitor build</summary></task-notification>", Reply: "The build passed.", StartedAt: 30},
		{Prompt: "no zoom on the crew", StartedAt: 40},
	}}}
	// One more, appended while it worked, heard live and not yet in the ledger.
	s.slipHeardActivity(Activity{TerminalID: "x", Phase: "thinking", Prompt: ptr("recruit a QA too")})
	got, reply := s.slipRound(a, "done", TurnView{})
	var texts []string
	for _, p := range got {
		texts = append(texts, p.text)
	}
	want := []string{"show the real prompt", "no zoom on the crew", "recruit a QA too"}
	if fmt.Sprint(texts) != fmt.Sprint(want) || reply != "The build passed." {
		t.Fatalf("round %q, reply %q", texts, reply)
	}
	if _, r := s.slipRound(a, "working", TurnView{}); r != "" {
		t.Fatalf("working, it has no answer yet: %q", r)
	}
	// Answered, with nothing asked since: the round just answered, its reply without markdown.
	b := FleetAgent{ID: "y", Phase: "replied"}
	s.slips.hist["y"] = &slipHist{at: "replied", records: []source.TurnRecord{
		{Prompt: "an older ask", Reply: "an older answer", StartedAt: 10, EndedAt: 11},
		{Prompt: "ship a preview", Reply: "**Shipped** 0.8.23", StartedAt: 12, EndedAt: 13},
	}}
	got, reply = s.slipRound(b, "done", TurnView{})
	if len(got) != 1 || got[0].text != "ship a preview" || reply != "Shipped 0.8.23" {
		t.Fatalf("the round just answered: %+v / %q", got, reply)
	}
	// Live: answered, then a new prompt: a new round.
	s.slipHeardActivity(Activity{TerminalID: "x", Phase: "replied", Prompt: ptr("recruit a QA too")})
	s.slipHeardActivity(Activity{TerminalID: "x", Phase: "thinking", Prompt: ptr("next thing")})
	if h := s.slips.heard["x"]; len(h.prompts) != 1 || h.prompts[0].text != "next thing" {
		t.Fatalf("after an answer the round starts again: %+v", h.prompts)
	}
}

// plannerID is the fixture's Planner, who waits on a menu.
func plannerID(t *testing.T, s *Store) string {
	t.Helper()
	for _, a := range s.openWorkspace().Agents {
		if a.Name == "Planner" {
			return a.ID
		}
	}
	t.Fatal("no Planner")
	return ""
}

// An agent waiting on a menu: its slip says the question, and opened it carries the card's rows,
// a press on one answering (owner 12-09: the slip said only "Needs your input").
func TestSlipCarriesTheWaitMenu(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	if !tt.HasText("Allow this edit to CHANGELOG.md?  · 3 choices") {
		t.Fatalf("the closed slip does not say the question: %q", tt.Texts())
	}
	s.slipFacePress(plannerID(t, s))
	settle(tt)
	rows := 0
	for _, x := range tt.Texts() {
		if len(x) > 3 && x[0] >= '1' && x[0] <= '9' && x[1] == ':' {
			rows++
		}
	}
	if rows < 2 {
		t.Fatalf("the open slip has no rows: %q", tt.Texts())
	}
}

// An agent gone offline before its reply was read still stands as a slip, done; read, it rests in the crew.
func TestUnreadOfflineKeepsItsSlip(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "w", Phase: "offline"}
	s.slips.hist = map[string]*slipHist{"w": {at: "offline", records: []source.TurnRecord{
		{Prompt: "keep artifacts sharp", Reply: "Pushed to dev b2033eadf; the change:\n- sharp edges\n- move and zoom", StartedAt: 1},
	}}}
	if !s.slipLive(a) {
		t.Fatal("an unread reply went to sleep in the crew")
	}
	if _, reply := s.slipRound(a, "done", TurnView{}); reply == "" || !strings.Contains(reply, "move and zoom") {
		t.Fatalf("the whole reply is not shown: %q", reply)
	}
	read := 2.0
	s.slips.hist["w"].records[0].SeenAt = &read
	if s.slipLive(a) {
		t.Fatal("read, it still stands as a slip")
	}
}

// Read here, an offline agent's slip goes, though its dead terminal still reports the reply
// unread (owner 12-09: Alma x Poteto's read would not close).
func TestOfflineReadCloses(t *testing.T) {
	s := &Store{Activity: map[string]Activity{"p": {TerminalID: "p", Phase: "replied"}}}
	a := FleetAgent{ID: "p", Phase: "offline"}
	s.slips.hist = map[string]*slipHist{"p": {at: "offline"}}
	if !s.slipLive(a) {
		t.Fatal("its unread reply should keep the slip")
	}
	s.slips.read = map[string]bool{"p": true}
	if s.slipLive(a) {
		t.Fatal("read here, the slip should go")
	}
}

// The HITL box's agent jumps to its slip, opened, in place of the floating card; an opened slip is
// card-sized until "more" (owner 12-10).
func TestBarAgentJumpsToItsSlip(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	live, _ := liveAndResting(t, s)
	s.m17BarOpen("agent", live.ID, false, rect{}, false)
	settle(tt)
	if s.slips.open != live.ID || s.m17.bar != nil {
		t.Fatalf("open %q, bar card %v", s.slips.open, s.m17.bar)
	}
	if !tt.HasText("MORE") {
		t.Fatalf("the open slip has no more: %q", tt.Texts())
	}
	must(t, tt.Click("more"))
	settle(tt)
	if !s.slips.more[live.ID] || !tt.HasText("LESS") {
		t.Fatal("more did not show the slip in full")
	}
}

// A recruit's brief names the agent that recruited it, from the workspace, so a restart that
// forgets the cable's signals does not take it for the owner's (owner 12-10).
func TestRecruitBriefNamesItsRecruiter(t *testing.T) {
	by := "apps"
	s := &Store{Workspace: &Workspace{Nodes: []Card{{ID: "mic", Kind: "terminal", Brief: "Build the phone's  microphone", RecruitedBy: &by}}}}
	a := FleetAgent{ID: "mic", Phase: "thinking"}
	s.slips.hist = map[string]*slipHist{"mic": {at: "thinking", records: []source.TurnRecord{{Prompt: "Build the phone's microphone", StartedAt: 1}}}}
	got, _ := s.slipRound(a, "working", TurnView{})
	if len(got) != 1 || got[0].from != "apps" {
		t.Fatalf("the brief's sender: %+v", got)
	}
	s.slips.hist["mic"].records = append(s.slips.hist["mic"].records, source.TurnRecord{Prompt: "and the speaker too", StartedAt: 2})
	got, _ = s.slipRound(a, "working", TurnView{})
	if len(got) != 2 || got[1].from != "" {
		t.Fatalf("a later prompt is not the recruiter's by default: %+v", got)
	}
}

// A prompt signed by its sender (cookrew ask / recruit: "[from: Name] …") is that agent's, by name,
// and reads without its signature (owner 12-10: an agent's prompt to another was taken for the owner's).
func TestSignedPromptNamesItsSender(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "mic", Phase: "thinking"}
	s.slips.hist = map[string]*slipHist{"mic": {at: "thinking", records: []source.TurnRecord{
		{Prompt: "[from: Apps Games] Build the phone's microphone", StartedAt: 1},
		{Prompt: "[from: Someone Elsewhere]\nand the speaker", StartedAt: 2},
	}}}
	got, _ := s.slipRound(a, "working", TurnView{})
	if len(got) != 2 || got[0].text != "Build the phone's microphone" || got[0].name != "Apps Games" || got[1].name != "Someone Elsewhere" || got[1].text != "and the speaker" {
		t.Fatalf("signed prompts: %+v", got)
	}
	if who, text := splitSender("plain words"); who != "" || text != "plain words" {
		t.Fatalf("unsigned: %q %q", who, text)
	}
}

// A working round counts from the prompt that woke the agent from idle, and every prompt
// appended while it works follows, even one worded exactly like the last (owner 12-11).
func TestSlipRoundKeepsTheOriginalAndAppendedPrompts(t *testing.T) {
	a := FleetAgent{ID: "x", Phase: "thinking"}
	start := 100.0
	s := &Store{Activity: map[string]Activity{a.ID: {Phase: "thinking", TurnStartedAt: &start}}}
	s.slipHeardActivity(Activity{TerminalID: a.ID, Phase: "thinking", Prompt: ptr("start on this"), TurnStartedAt: &start})
	next := 200.0
	s.slipHeardActivity(Activity{TerminalID: a.ID, Phase: "thinking", Prompt: ptr("and this too"), TurnStartedAt: &next})
	again := 300.0
	s.slipHeardActivity(Activity{TerminalID: a.ID, Phase: "thinking", Prompt: ptr("and this too"), TurnStartedAt: &again})
	round, _ := s.slipRound(a, "working", TurnViewOf(s.activityOf(a)))
	want := []string{"start on this", "and this too", "and this too"}
	if len(round) != len(want) {
		t.Fatalf("the round is %+v, want %v", round, want)
	}
	for i, w := range want {
		if round[i].text != w {
			t.Fatalf("the round is %+v, want %v", round, want)
		}
	}
}
