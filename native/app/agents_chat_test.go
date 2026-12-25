package app

import (
	"context"
	"encoding/json"
	"errors"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func TestChatStationsKeepOneSeatAndOneArtifact(t *testing.T) {
	shared := FleetAttachment{ID: "walk", Title: "Sign-in walkthrough"}
	old, recent := 10.0, 20.0
	ws := &FleetWorkspace{Agents: []FleetAgent{
		{ID: "idle", Phase: "idle", PhaseSince: &old, Attachments: []FleetAttachment{shared}},
		{ID: "done", Phase: "replied", PhaseSince: &recent},
		{ID: "work", Phase: "thinking", PhaseSince: &old, Attachments: []FleetAttachment{shared}},
		{ID: "wait", Phase: "waiting", Attachments: []FleetAttachment{shared}},
	}}
	s := &Store{}
	got := s.chatStations(ws)
	if len(got.bench) != 1 || len(got.feed) != 3 || len(got.waiting) != 1 || len(got.hitl) != 2 {
		t.Fatalf("stations: bench %d feed %d waiting %d hitl %d", len(got.bench), len(got.feed), len(got.waiting), len(got.hitl))
	}
	arts := chatArtifacts(ws, got)
	if arts.total() != 1 || len(arts.byAgent["wait"]) != 1 {
		t.Fatalf("shared artifact has no unique home: %+v", arts)
	}
	s.chatReadAt = map[string]chatRead{"done": {recent, recent, 25}}
	got = s.chatStations(ws)
	if len(got.feed) != 2 || got.bench[0].ID != "done" {
		t.Fatalf("read agent should head the bench: %+v", got)
	}
	next := 30.0
	ws.Agents[1].PhaseSince = &next
	if !s.chatUnread(ws.Agents[1]) {
		t.Fatal("a read receipt hid a subsequent reply")
	}
	ws.Agents[2].Phase, ws.Agents[3].Phase = "idle", "idle"
	arts = chatArtifacts(ws, s.chatStations(ws))
	if len(arts.shelf) != 1 || arts.total() != 1 {
		t.Fatalf("artifact did not fall back to the shelf: %+v", arts)
	}
}

func TestChatPreviewAcrossWidths(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done" // the tour has its own test
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].Kind == "browser" || s.Workspace.Nodes[i].Kind == "note" {
			s.Workspace.Nodes[i].Pinned = true
			break
		}
	}
	settle(tt)
	if !tt.HasText("BENCH · 4 AGENTS") || !tt.HasText("SHELF · 4 ARTIFACTS") || !tt.HasText("3 ACTIVE") {
		t.Fatalf("desktop stations missing: %q", tt.Texts())
	}
	// The dock's HITL box is the page's needs-you (owner 12-10: 不用额外加): its faces are the
	// agents of this room that wait on the owner or hold an unread reply.
	var docked []string
	for _, f := range s.p6AgentFaces() {
		if f.remote == nil && !f.isAway {
			docked = append(docked, f.a.Name)
		}
	}
	if len(docked) == 0 {
		t.Fatalf("the dock's HITL box is empty: %q", tt.Texts())
	}
	// A press on the bench opens an agent in full (TestBenchOpensOnPressAndNeverSaysOffline): pick it as the box does.
	s.chatPick(chatAgentNamed(t, s, "Planner"), true)
	settle(tt)
	if !tt.HasText("Allow this edit to CHANGELOG.md?") {
		t.Fatalf("HITL question not selected: %q", tt.Texts())
	}
	save := func(name string) {
		t.Helper()
		dir := os.Getenv("CHAT_SHOT")
		if dir == "" {
			return
		}
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	// The pinned artifacts stay on the chat page (owner 12-10: the preview had lost them), and the
	// feed head's button folds and opens them.
	if len(s.railCards()) == 0 {
		t.Fatal("the fixture pins nothing")
	}
	if !tt.HasText("PINNED ARTIFACTS") {
		t.Fatalf("no pinned panel on the chat page: %q", tt.Texts())
	}
	if tt.HasText("Pinned Artifacts »") || tt.HasText("Tour") {
		t.Fatal("the feed head still carries the panel's and the tour's pills")
	}
	must(t, tt.Click("Fold the pinned rail"))
	settle(tt)
	if tt.HasText("PINNED ARTIFACTS") {
		t.Fatalf("the head did not fold the panel: %q", tt.Texts())
	}
	must(t, tt.Click("Open the pinned artifacts"))
	settle(tt)
	if !tt.HasText("PINNED ARTIFACTS") {
		t.Fatalf("the « PINNED tab did not open the panel again: %q", tt.Texts())
	}
	save("desktop.png")
	tt.SetSize(390, 800)
	atRest(t, s, tt)
	// The phone's screen is the chat's alone (owner 12-17): no station tabs over it.
	if findPrefix(tt, "Bench · ") || findPrefix(tt, "Shelf · ") {
		t.Fatalf("the phone still has station tabs: %q", tt.Texts())
	}
	save("phone.png")
}

// Bench & Shelf: its line and its edge drag the agents' share and the width, kept in bounds.
func TestChatSideResizes(t *testing.T) {
	s := &Store{}
	if s.chatSideWidth(1000) != chatSideDefaultW || s.chatSideSplit() != 0.5 {
		t.Fatal("defaults")
	}
	s.chatSideW = 900
	if got := s.chatSideWidth(1000); got != 500 {
		t.Fatalf("width not kept to half the page: %v", got)
	}
	s.chatSideW = 10
	if got := s.chatSideWidth(1000); got != chatSideMinW {
		t.Fatalf("width under its floor: %v", got)
	}
}

// The new page's tour: it starts by itself the first time, rings each station in turn, and once
// done (or skipped) it is kept seen in the shell's prefs and does not come back by itself.
func TestChatTourRunsOnceAndIsKept(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "" // the fixture skips the tour; this test is about it
	prefs := filepath.Join(t.TempDir(), "prefs.json")
	s.shell.prefs = prefs
	settle(tt)
	settle(tt)
	if !s.chatTour.on || !tt.HasText("Bench & Shelf") || !tt.HasText("NEW AGENTS PAGE · 1 OF 5") {
		t.Fatalf("the tour did not start: %q", tt.Texts())
	}
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		f, err := os.Create(filepath.Join(dir, "tour.png"))
		if err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
	for _, want := range []string{"The conversation", "Needs you", "Pinned artifacts", "The box"} {
		must(t, tt.Click("Next"))
		settle(tt)
		if !tt.HasText(want) {
			t.Fatalf("step %q not shown: %q", want, tt.Texts())
		}
	}
	must(t, tt.Click("Done"))
	settle(tt)
	if s.chatTour.on || s.shell.chatTour != "done" {
		t.Fatal("the tour did not end")
	}
	raw, err := os.ReadFile(prefs)
	if err != nil || !strings.Contains(string(raw), `"cookrew.agents-chat-tour":"done"`) {
		t.Fatalf("the tour's end was not kept: %s %v", raw, err)
	}
	settle(tt)
	if s.chatTour.on {
		t.Fatal("the tour came back by itself")
	}
	s.chatTourStart()
	settle(tt)
	if !s.chatTour.on {
		t.Fatal("the tour does not run again")
	}
}

// A block shows every prompt of its round, the appended ones too (owner 12-10).
func TestChatBlockShowsAppendedPrompts(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	var id string
	for _, a := range s.openWorkspace().Agents {
		if a.Name == "Reviewer" {
			id = a.ID
		}
	}
	s.slipHeardActivity(Activity{TerminalID: id, Phase: "thinking", Prompt: ptr("first ask of the round")})
	s.slipHeardActivity(Activity{TerminalID: id, Phase: "thinking", Prompt: ptr("and one appended while it works")})
	settle(tt)
	if !tt.HasText("first ask of the round") || !tt.HasText("and one appended while it works") {
		t.Fatalf("appended prompts not shown: %q", tt.Texts())
	}
}

// A message never leaves the feed on its own (owner 12-10): a working or waiting agent keeps its
// message, an unread reply keeps its, and only Got it (or a reply to it) burns it.
func TestChatMessagesStayUntilRead(t *testing.T) {
	waiting, working, replied := 1.0, 2.0, 3.0
	ws := &FleetWorkspace{Agents: []FleetAgent{
		{ID: "w", Phase: "waiting", PhaseSince: &waiting},
		{ID: "t", Phase: "thinking", PhaseSince: &working},
		{ID: "r", Phase: "replied", PhaseSince: &replied},
	}}
	s := &Store{}
	got := s.chatStations(ws)
	ids := map[string]bool{}
	for _, a := range got.feed {
		ids[a.ID] = true
	}
	for _, id := range []string{"w", "t", "r"} {
		if !ids[id] {
			t.Fatalf("a message left the feed on its own: %s of %v", id, got.feed)
		}
	}
	if len(got.hitl) != 2 {
		t.Fatalf("the box should hold the waiting and the unread: %v", got.hitl)
	}
	s.chatReadAt = map[string]chatRead{"r": {replied, replied, 5}}
	got = s.chatStations(ws)
	for _, a := range got.feed {
		if a.ID == "r" {
			t.Fatal("a read reply is still in the feed")
		}
	}
}

// One agent, one status icon: the timeline face for a monitoring agent is the bench's resting
// face, never a working lap (owner 12-12: 两个agent status图标不统一).
func TestMonitoringFaceMatchesTheBench(t *testing.T) {
	s := &Store{}
	s.deep.watch.mons = map[string][]MonitorInfo{"m": {{Kind: "monitor"}}}
	a := FleetAgent{ID: "m", Phase: "idle"}
	if got := s.chatFaceStatus(a, "working", true); got != s.benchStatus(a) || got != "idle" {
		t.Fatalf("timeline face %q, bench %q", got, s.benchStatus(a))
	}
	if got := s.chatFaceStatus(a, "working", false); got != "working" {
		t.Fatalf("a working agent's own face changed: %q", got)
	}
}

// A monitoring agent (or one parked on its subagents) is still working: it stays in the timeline,
// waiting on another task or another person (owner 12-10).
func TestMonitoringStaysInTheChat(t *testing.T) {
	s := &Store{}
	s.deep.watch.mons = map[string][]MonitorInfo{"m": {{Kind: "shell"}}}
	a := FleetAgent{ID: "m", Phase: "idle"}
	if !s.chatWatching(a) || s.chatWatching(FleetAgent{ID: "x", Phase: "idle"}) {
		t.Fatal("a monitoring agent is not told from a resting one")
	}
	s.deep.watch.subs = map[string][]SubagentInfo{"m": {{State: "running"}}}
	if w, tone := s.chatWatchWords(a); w != "waiting for 1 subagent · 1 shell" || tone != "delegating" {
		t.Fatalf("the delegating word: %q %q", w, tone)
	}
	s.deep.watch.subs = nil
	if w, _ := s.chatWatchWords(a); w != "shell running · 1" {
		t.Fatalf("the shell word: %q", w)
	}
	s.deep.watch.mons["m"] = []MonitorInfo{{Kind: "monitor"}}
	if w, tone := s.chatWatchWords(a); w != "monitoring · 1" || tone != "monitoring" {
		t.Fatalf("the monitoring word: %q %q", w, tone)
	}
	ws := &FleetWorkspace{Agents: []FleetAgent{a, {ID: "x", Phase: "idle"}}}
	got := s.chatStations(ws)
	if len(got.feed) != 1 || got.feed[0].ID != "m" {
		t.Fatalf("the monitoring agent left the timeline: %+v", got)
	}
}

// An ACTIVE block's monitoring and shell words open what it watches, as the full view's word next to
// the face does (owner 12-10): the head word and the "… monitoring" line both toggle the panel, and
// ×, a press outside, or the watch ending close it.
func TestChatWatchWordsOpenThePanel(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	a := chatAgentNamed(t, s, "Reviewer")
	now := float64(time.Now().UnixMilli())
	s.deep.watch.mons = map[string][]MonitorInfo{a.ID: {
		{ID: "ci", Kind: "monitor", Description: "Watch CI for the release", StartedAt: now - 60_000, LastEvent: ptr("build 412 green")},
		{ID: "sh", Kind: "shell", Description: "Build the console", StartedAt: now - 22_000},
	}}
	settle(tt)
	if tt.HasText("Build the console") {
		t.Fatal("the panel is open before a press")
	}
	must(t, tt.Click("Background activity"))
	settle(tt)
	if s.chatWatchOpen != a.ID {
		t.Fatalf("the head word did not open the panel: %q", tt.Texts())
	}
	for _, want := range []string{"MONITORING · 1", "Watch CI for the release", "build 412 green", "SHELL RUNNING · 1", "Build the console"} {
		if !tt.HasText(want) {
			t.Errorf("panel: missing %q in %q", want, tt.Texts())
		}
	}
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		if f, err := os.Create(filepath.Join(dir, "watch.png")); err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
	must(t, tt.Click("Close"))
	settle(tt)
	if s.chatWatchOpen != "" || tt.HasText("Build the console") {
		t.Fatal("× left the panel open")
	}
	must(t, tt.Click("Background activity (line)"))
	settle(tt)
	if s.chatWatchOpen != a.ID {
		t.Fatal("the watching line did not open the panel")
	}
	word, ok := tt.Find("Background activity (line)")
	if !ok {
		t.Fatal("no watching line")
	}
	tt.FingerDown(word.X+word.W/2, word.Y+word.H/2)
	tt.FingerUp(word.X+word.W/2, word.Y+word.H/2)
	settle(tt)
	if s.chatWatchOpen != "" {
		t.Fatal("a second press on the line left the panel open")
	}
	must(t, tt.Click("Background activity"))
	settle(tt)
	delete(s.deep.watch.mons, a.ID)
	settle(tt)
	if s.chatWatchOpen != "" || tt.HasText("Build the console") {
		t.Fatal("the panel stayed open after the watch ended")
	}
}

// A face given a phase is inked first: thinking and replied have no avatar art, and would draw the
// shell's terminal mark (owner 12-10: 图标不对).
func TestChatFaceInkStatus(t *testing.T) {
	if inkStatusOf("thinking") != "working" || inkStatusOf("replied") != "done" || inkStatusOf("waiting") != "waiting" || inkStatusOf("idle") != "idle" {
		t.Fatal("a phase is not inked")
	}
}

// chatAgentNamed is the open workspace's agent of that name.
func chatAgentNamed(t *testing.T, s *Store, name string) FleetAgent {
	t.Helper()
	for _, a := range s.openWorkspace().Agents {
		if a.Name == name {
			return a
		}
	}
	t.Fatalf("no agent %s", name)
	return FleetAgent{}
}

// The bench never marks an agent offline, and a press anywhere on an agent opens it in full:
// there is no separate open button (owner 12-10).
func TestBenchOpensOnPressAndNeverSaysOffline(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	notes := chatAgentNamed(t, s, "Notes")
	setPhase(t, s, notes.ID, "offline")
	settle(tt)
	for _, text := range tt.Texts() {
		if strings.Contains(strings.ToLower(text), "offline") {
			t.Fatalf("the bench says offline: %q", tt.Texts())
		}
	}
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		if f, err := os.Create(filepath.Join(dir, "bench.png")); err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
	if hasLabel(tt, "Open Notes in full") {
		t.Fatal("the bench still has an open button")
	}
	must(t, tt.Click("Open Notes, resting"))
	settle(tt)
	if s.full != notes.ID {
		t.Fatalf("a press on the agent did not open it: full %q", s.full)
	}
}

// The bench says what the timeline says: an unread reply in the ledger never covers a turn that is
// running, waiting or failed, and a read reply is burnt, so its agent rests though its phase says replied.
func TestBenchStatusMatchesTheTurn(t *testing.T) {
	at := 3.0
	s := &Store{chatShown: map[string]bool{}}
	s.slips.hist = map[string]*slipHist{}
	unreadReply := []source.TurnRecord{{Prompt: "go", Reply: "did it", StartedAt: 2, EndedAt: 3}}
	for _, tc := range []struct {
		name, phase string
		unread      bool
		want        string
	}{
		{"working with an unread last reply", "thinking", true, "working"},
		{"waiting with an unread last reply", "waiting", true, "waiting"},
		{"resting with an unread last reply", "idle", true, "done"},
		{"resting, all read", "idle", false, "idle"},
		{"replied, unread", "replied", false, "done"},
		{"offline", "offline", false, "idle"},
	} {
		a := FleetAgent{ID: tc.name, Phase: tc.phase, PhaseSince: &at}
		if tc.unread {
			s.chatShown[a.ID] = true
			s.slips.hist[a.ID] = &slipHist{at: "-", records: unreadReply}
		}
		if got := s.benchStatus(a); got != tc.want {
			t.Errorf("%s: bench says %q, want %q", tc.name, got, tc.want)
		}
	}
	read := FleetAgent{ID: "read", Phase: "replied", PhaseSince: &at}
	s.chatReadAt = map[string]chatRead{"read": {s.slipSince(read), at, 4}}
	if got := s.benchStatus(read); got != "idle" {
		t.Errorf("a read reply still says %q on the bench, want idle", got)
	}
}

// A block that stood in the timeline stays until read, though its agent went back to rest
// (owner 12-10: 不要把timeline里面的记录消掉，记录只能用户读过之后才能消).
func TestShownBlockStaysUntilRead(t *testing.T) {
	past := 3.0
	a := FleetAgent{ID: "x", Phase: "idle", PhaseSince: &past}
	s := &Store{chatShown: map[string]bool{"x": true}}
	s.slips.hist = map[string]*slipHist{"x": {at: "-", records: []source.TurnRecord{{Prompt: "go", Reply: "did it", StartedAt: 2, EndedAt: 3}}}}
	ws := &FleetWorkspace{Agents: []FleetAgent{a}}
	got := s.chatStations(ws)
	if len(got.feed) != 1 || len(got.bench) != 0 {
		t.Fatalf("an unread block left the timeline: %+v", got)
	}
	s.chatReadAt = map[string]chatRead{"x": {3, 3, 4}}
	got = s.chatStations(ws)
	if len(got.feed) != 0 || len(got.bench) != 1 {
		t.Fatalf("a read block stayed: %+v", got)
	}
}

// A fresh Store has no local read watermark, as after reinstalling the app.
// The fleet can still say replied while the Mac's checkpoint is already read.
func TestChatFreshStoreUsesDurableReadDespiteStaleFleet(t *testing.T) {
	seen := 90.0
	a := FleetAgent{ID: "agent", Phase: "replied"}
	ws := &FleetWorkspace{Agents: []FleetAgent{a}}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{UUID: "known", Reply: "Already read", Final: true, EndedAt: 80, SeenAt: &seen},
	}}}
	lanes := s.chatStations(ws)
	if len(lanes.feed) != 0 || len(lanes.hitl) != 0 || len(lanes.bench) != 1 {
		t.Fatalf("a read reply came back in a fresh store: %+v", lanes)
	}
	started := 95.0
	s.Activity = map[string]Activity{a.ID: {Phase: "replied", ReplyStartedAt: started}}
	lanes = s.chatStations(ws)
	if len(lanes.feed) != 1 || len(lanes.hitl) != 1 {
		t.Fatalf("a new live reply was hidden by an older read: %+v", lanes)
	}
	s.Activity = nil
	newWords := "Brand new reply"
	ws.Agents = []FleetAgent{{ID: a.ID, Phase: "replied", Reply: &newWords, PhaseSince: &started}}
	if lanes := s.chatStations(ws); len(lanes.feed) != 1 || len(lanes.hitl) != 1 {
		t.Fatalf("a newer fleet reply was hidden before activity arrived: %+v", lanes)
	}
}

// Owner 12-11: a tap on Mark read shows its result at once; the relay's
// round trip is not the button's, and a write the Mac refuses puts the reply
// back, never leaving a read it did not keep.
func TestChatMarkReadIsInstantAndUndoneOnFailure(t *testing.T) {
	noUndo(t)
	release := make(chan error, 1)
	s, _, pump, cancel := deepStoreAs(t, func(deep *deepSource) source.Source { return &stallingReplySource{deepSource: deep, done: release} })
	defer cancel()
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	atRest(t, s, tt)
	a := chatAgentNamed(t, s, "Checker")
	must(t, tt.Click("Checker, replied"))
	settle(tt)
	must(t, tt.Click("Got it"))
	// No pump, no reply from the Mac: the block is already gone.
	if s.chatUnread(a) || tt.HasText("Got it") {
		t.Fatal("Mark read waited for the Mac before it showed")
	}
	release <- errors.New("the Mac did not keep it")
	pump("the failure lands", func() bool { return s.chatUnread(a) })
	settle(tt)
	if !tt.HasText("Got it") {
		t.Fatal("a refused read did not come back")
	}
	must(t, tt.Click("Got it"))
	release <- nil
	pump("the read lands", func() bool { return !s.chatUnread(a) })
	settle(tt)
	if tt.HasText("Got it") {
		t.Fatal("a kept read stayed in the feed")
	}
}

type stallingReplySource struct {
	*deepSource
	done chan error
}

func (r *stallingReplySource) TurnSeen(_ context.Context, _ string) error          { return <-r.done }
func (*stallingReplySource) HitlCutoff(context.Context) (float64, error)           { return 0, nil }
func (*stallingReplySource) HitlMarks(context.Context, []map[string]any) error     { return nil }
func (*stallingReplySource) ReadHitlBook(context.Context) (json.RawMessage, error) { return nil, nil }

// Owner 12-11: a tap that lands before the Mac has finished the reply it
// showed is not an error. The reply leaves the feed at once, and the exact
// checkpoint is acknowledged as soon as the ledger carries it.
func TestChatHeldReadAcknowledgesWhenTheReplyFinishes(t *testing.T) {
	at := 20.0
	reply := source.TurnRecord{Prompt: "go", Reply: "an answer", UUID: "u1", StartedAt: 15, EndedAt: 20}
	a := FleetAgent{ID: "sync", Phase: "replied", PhaseSince: &at}
	src := &syncingReplySource{accountSource: &accountSource{}, final: false}
	s, pump := chatSyncStore(t, src, a)
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{reply}}}
	if !s.chatUnread(a) {
		t.Fatal("the reply did not start unread")
	}
	s.chatMarkRead(a)
	if s.chatUnread(a) {
		t.Fatal("Mark read waited for the Mac before it showed")
	}
	if s.pr.err != "" {
		t.Fatalf("the tap asked the owner to try again: %q", s.pr.err)
	}
	if s.chatHeldReads[a.ID] == nil {
		t.Fatal("the early read was not held")
	}
	src.finish(reply)
	pump(t, "the exact read", func() bool { return len(src.seen()) == 1 })
	if got := src.seen(); got[0].UUID != "u1" {
		t.Fatalf("read %+v instead of u1", got[0])
	}
	pump(t, "the held read to clear", func() bool { return s.chatHeldReads[a.ID] == nil })
	if s.pr.err != "" {
		t.Fatalf("the finished read complained: %q", s.pr.err)
	}
}

// The ledger itself can lag the feed: no turn at all when the tap lands.
// Reading the turns as they arrive finds the checkpoint, never a newer one.
func TestChatHeldReadFindsTheReplyInTheLedger(t *testing.T) {
	at := 20.0
	reply := source.TurnRecord{Prompt: "go", Reply: "an answer", UUID: "u2", StartedAt: 15, EndedAt: 20, Final: true}
	a := FleetAgent{ID: "lag", Phase: "replied", PhaseSince: &at}
	src := &syncingReplySource{accountSource: &accountSource{}, final: true}
	s, pump := chatSyncStore(t, src, a)
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-"}}
	s.chatMarkRead(a)
	if s.chatUnread(a) || s.pr.err != "" {
		t.Fatalf("the early read showed late or complained: unread %v, said %q", s.chatUnread(a), s.pr.err)
	}
	src.add(reply)
	pump(t, "the exact read", func() bool { return len(src.seen()) == 1 })
	if got := src.seen(); got[0].UUID != "u2" {
		t.Fatalf("read %+v instead of u2", got[0])
	}
}

// A new turn before the held one landed must never be marked read in its
// place: the reply the owner tapped is the one that leaves, no other.
func TestChatHeldReadNeverMarksANewerTurn(t *testing.T) {
	at := 20.0
	a := FleetAgent{ID: "next", Phase: "replied", PhaseSince: &at}
	src := &syncingReplySource{accountSource: &accountSource{}, final: true}
	s, pump := chatSyncStore(t, src, a)
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-"}}
	s.chatMarkRead(a)
	pump(t, "the first try", func() bool {
		held := s.chatHeldReads[a.ID]
		return held != nil && held.tries > 0
	})
	next := 40.0
	src.add(source.TurnRecord{Prompt: "again", Reply: "a newer answer", UUID: "u4", StartedAt: 35, EndedAt: 40, Final: true})
	s.Machines[0].Snapshot.Workspaces[0].Agents[0].PhaseSince = &next
	pump(t, "the held read to give up", func() bool { return s.chatHeldReads[a.ID] == nil })
	if got := src.seen(); len(got) != 0 {
		t.Fatalf("a newer turn was marked read: %+v", got)
	}
	if !s.chatUnread(s.Machines[0].Snapshot.Workspaces[0].Agents[0]) {
		t.Fatal("the newer reply did not stay unread")
	}
}

// A reply the Mac never finishes comes back unread, silently: the tap was
// honest, there is nothing for the owner to retry.
func TestChatHeldReadGivesBackAnUnfinishedReply(t *testing.T) {
	at := 20.0
	reply := source.TurnRecord{Prompt: "go", Reply: "an answer", UUID: "u3", StartedAt: 15, EndedAt: 20}
	a := FleetAgent{ID: "never", Phase: "replied", PhaseSince: &at}
	src := &syncingReplySource{accountSource: &accountSource{}, final: false}
	s, pump := chatSyncStore(t, src, a)
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{reply}}}
	s.chatMarkRead(a)
	s.chatHeldReads[a.ID].until = time.Now()
	pump(t, "the held read to give up", func() bool { return s.chatHeldReads[a.ID] == nil })
	if !s.chatUnread(a) {
		t.Fatal("a reply the Mac never kept stayed read")
	}
	if s.pr.err != "" {
		t.Fatalf("giving the reply back complained: %q", s.pr.err)
	}
}

// chatSyncStore runs a Store whose updates the test pumps, so every callback
// and every Store field is touched on one goroutine.
func chatSyncStore(t *testing.T, src source.Source, a FleetAgent) (*Store, func(*testing.T, string, func() bool)) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.ctx = ctx
	s.update = func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	}
	s.src = src
	s.Machines = []Machine{{Local: true, Snapshot: &FleetSnapshot{Workspaces: []FleetWorkspace{{ID: "w", Agents: []FleetAgent{a}}}}}}
	pump := func(t *testing.T, what string, ready func() bool) {
		t.Helper()
		deadline := time.Now().Add(testSlow * 10 * time.Second)
		for !ready() {
			if time.Now().After(deadline) {
				t.Fatalf("waiting for %s", what)
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(5 * time.Millisecond):
			}
		}
	}
	return s, pump
}

// syncingReplySource is a Mac that refuses an exact read until it has finished
// the turn, and whose /turns may not carry it yet.
type syncingReplySource struct {
	*accountSource
	mu    sync.Mutex
	turns []source.TurnRecord
	final bool
	acks  []source.TurnRecord
}

func (*syncingReplySource) TurnSeen(context.Context, string) error            { return nil }
func (*syncingReplySource) HitlCutoff(context.Context) (float64, error)       { return 0, nil }
func (*syncingReplySource) HitlMarks(context.Context, []map[string]any) error { return nil }
func (*syncingReplySource) ReadHitlBook(context.Context) (json.RawMessage, error) {
	return nil, nil
}

func (r *syncingReplySource) add(rec source.TurnRecord) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.turns = append(r.turns, rec)
}

func (r *syncingReplySource) finish(rec source.TurnRecord) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.turns = append(r.turns, rec)
	r.final = true
}

func (r *syncingReplySource) seen() []source.TurnRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]source.TurnRecord(nil), r.acks...)
}

func (*syncingReplySource) ForkTerminal(context.Context, string, *int) error { return nil }

func (r *syncingReplySource) ListTurns(context.Context, string) ([]source.TurnRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]source.TurnRecord(nil), r.turns...), nil
}

func (r *syncingReplySource) ReplySeen(_ context.Context, _ string, rec source.TurnRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.final {
		return errors.New("not a finished reply")
	}
	r.acks = append(r.acks, rec)
	return nil
}

// Use the actual dock hit target rather than the timeline's separate click handler:
// the dock used to send TurnSeen after the navigation hook returned.
func TestChatHITLAvatarOnlyNavigates(t *testing.T) {
	noUndo(t)
	reads := make(chan string, 4)
	s, _, pump, cancel := deepStoreAs(t, func(deep *deepSource) source.Source { return &chatReadSource{deepSource: deep, reads: reads} })
	defer cancel()
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	atRest(t, s, tt)
	a := chatAgentNamed(t, s, "Checker")
	must(t, tt.Click("Checker, replied"))
	settle(tt)
	if s.m17.bar != nil || s.slips.flash != a.ID || !s.chatUnread(a) || !tt.HasText("Got it") {
		t.Fatalf("the avatar did not leave the message available: %q", tt.Texts())
	}
	s.chatFull(a)
	s.m17FullSeen()
	s.openFull("")
	settle(tt)
	must(t, tt.Click("Got it"))
	pump("Got it", func() bool { return !s.chatUnread(a) })
	settle(tt)
	if tt.HasText("Got it") {
		t.Fatal("the acknowledged reply is still in the timeline")
	}
	select {
	case got := <-reads:
		if got != a.ID {
			t.Fatalf("read %s instead of %s", got, a.ID)
		}
	case <-time.After(time.Second):
		t.Fatal("Mark read did not reach the source")
	}
	select {
	case got := <-reads:
		t.Fatalf("unexpected second read for %s", got)
	case <-time.After(30 * time.Millisecond):
	}
}

type chatReadSource struct {
	*deepSource
	reads chan string
}

func (r *chatReadSource) TurnSeen(_ context.Context, id string) error {
	r.reads <- id
	return nil
}

func (*chatReadSource) HitlCutoff(context.Context) (float64, error)           { return 0, nil }
func (*chatReadSource) HitlMarks(context.Context, []map[string]any) error     { return nil }
func (*chatReadSource) ReadHitlBook(context.Context) (json.RawMessage, error) { return nil, nil }

// An interrupted turn's prompt is not carried into the next one (owner 12-10: 打断以后，再继续说话，
// 显示之前的提示词): the round starts at the live turn, not at the last answered one.
func TestInterruptedPromptLeavesTheRound(t *testing.T) {
	s := &Store{}
	start := 5000.0
	s.Activity = map[string]Activity{"x": {TerminalID: "x", Phase: "thinking", TurnStartedAt: &start}}
	a := FleetAgent{ID: "x", Phase: "thinking"}
	s.slips.hist = map[string]*slipHist{"x": {at: "-", records: []source.TurnRecord{
		{Prompt: "an answered ask", Reply: "done", StartedAt: 1000, EndedAt: 1500},
		{Prompt: "interrupted ask", StartedAt: 3000, EndedAt: 4000},
		{Prompt: "the new ask", StartedAt: 5200},
	}}}
	got, _ := s.slipRound(a, "working", TurnView{})
	if len(got) != 1 || got[0].text != "the new ask" {
		t.Fatalf("the interrupted prompt came along: %+v", got)
	}
}

// A portrait phone keeps one column: the feed full width, the bench and the shelf as stations
// behind 44-high tabs (owner 12-10: 当前desktop视图适配一下手机竖屏版本).
func TestChatPhoneStations(t *testing.T) {
	sorbetOn(t)
	// THE PHONE'S CHAT PAGE ALONE (owner 12-17: 「这一屏只显示chat页面即可，bench和shelf都可以在胶囊里打开，
	// 另外在胶囊里增加new agent和new artifact的选项，分别在agents/artifacts列表all的左边」): no tabs; the
	// capsule's lists open the bench and the shelf (ALL ›), and + NEW left of ALL lists the makers.
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	s.p6.faceAt = func() float64 { return 0 }
	tt.SetSize(390, 844)
	atRest(t, s, tt)
	saveShot := func(name string) {
		dir := os.Getenv("PHONE_SHOT")
		if dir == "" {
			return
		}
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	if findPrefix(tt, "Bench · ") || findPrefix(tt, "Shelf · ") {
		t.Fatalf("station tabs over the chat: %q", tt.Texts())
	}
	// The phone's head is the Active card: the agent the feed shows, and which of the three.
	if heroLabel(tt) == "" || !strings.HasSuffix(heroLabel(tt), " of 3 active. Next active agent") {
		t.Fatalf("the chat is not the page: %q", tt.Texts())
	}
	saveShot("bench-phone-chat.png")

	// Agents list: + NEW sits left of ALL, and lists the harnesses.
	if !s.clickPrefix(tt, "Agents, ") {
		t.Fatal("no agents icon")
	}
	settle(tt)
	plus, okPlus := tt.Find("New agent")
	all, okAll := tt.Find("All agents")
	if !okPlus || !okAll || plus.X >= all.X {
		t.Fatalf("+ NEW is not left of ALL: %+v %v / %+v %v", plus, okPlus, all, okAll)
	}
	saveShot("bench-phone-agents-list.png")
	must(t, tt.Click("New agent"))
	settle(tt)
	if !findPrefix(tt, "New ") || !tt.HasText("NEW AGENT · CHOOSE WHAT IT RUNS") {
		t.Fatalf("+ NEW did not list the harnesses: %q", tt.Texts())
	}
	saveShot("bench-phone-new-agent.png")
	must(t, tt.Click("New agent")) // and back to the list
	settle(tt)
	must(t, tt.Click("All agents"))
	settle(tt)
	if s.chatSheet != "bench" || !tt.HasText("Notes") {
		t.Fatalf("ALL did not open the bench: sheet %q %q", s.chatSheet, tt.Texts())
	}
	for i := 0; i < 10; i++ { // the page eases in (phone_motion.go)
		tt.Advance(50 * time.Millisecond)
		tt.Frame()
	}
	saveShot("bench-phone-bench.png")
	must(t, tt.Click("Back to the chat"))
	settle(tt)
	if s.chatSheet != "" || heroLabel(tt) == "" {
		t.Fatalf("no way back to the chat: %q", tt.Texts())
	}

	// Artifacts list: + NEW lists the kinds; ALL opens the shelf.
	if !s.clickPrefix(tt, "Artifacts, ") {
		t.Fatal("no artifacts icon")
	}
	settle(tt)
	must(t, tt.Click("New artifact"))
	settle(tt)
	if _, ok := tt.Find("New note"); !ok {
		t.Fatalf("+ NEW did not list the kinds: %q", tt.Texts())
	}
	saveShot("bench-phone-new-artifact.png")
	must(t, tt.Click("All artifacts"))
	settle(tt)
	if s.chatSheet != "shelf" || !tt.HasText("release-checklist") {
		t.Fatalf("ALL did not open the shelf: sheet %q %q", s.chatSheet, tt.Texts())
	}
	for i := 0; i < 10; i++ {
		tt.Advance(50 * time.Millisecond)
		tt.Frame()
	}
	saveShot("bench-phone-shelf.png")
}

// A running block offers Reply but never Mark read (owner 12-10: 运行状态不该有mark read).
func TestChatRunningHasNoMarkRead(t *testing.T) {
	for _, tc := range []struct {
		status      string
		unread      bool
		read, reply bool
	}{
		{"working", true, false, true},
		{"working", false, false, true},
		{"done", true, true, true},
		{"waiting", true, true, true},
		{"idle", false, false, false},
	} {
		read, reply := chatActions(tc.status, tc.unread)
		if read != tc.read || reply != tc.reply {
			t.Errorf("%s unread=%v: read=%v reply=%v, want read=%v reply=%v", tc.status, tc.unread, read, reply, tc.read, tc.reply)
		}
	}
}

// A busy conversation builds only the rows in sight (owner 12-10: 滑动有点不跟手): 60 agents on a
// portrait phone render a handful of their rows, and panning still finds the rest.
func TestChatCullsRowsOffScreen(t *testing.T) {
	s := chatFeedStore()
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 390, 844)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	for i := 0; i < 4; i++ {
		tt.Frame()
	}
	built := 0
	for _, x := range tt.Texts() {
		if strings.HasPrefix(x, "Agent ") {
			built++
		}
	}
	if built == 0 || built >= 40 {
		t.Fatalf("%d of 60 rows built at once", built)
	}
	s.chatScroll.Y = math.MaxFloat32
	for i := 0; i < 4; i++ {
		tt.Frame()
	}
	found := false
	for _, x := range tt.Texts() {
		if x == "Agent 59" {
			found = true
		}
	}
	if !found {
		t.Fatal("the last row is never built when scrolled to the end")
	}
}

// With the keyboard up, one press on Send sends and clears the draft (owner 12-10: 手机上点发送
// 会先释放键盘，才能真的点到): the composer sends on the press, not after the keyboard goes.
func TestChatPhoneSendOnePress(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt.SetSize(390, 844)
	atRest(t, s, tt)
	reviewer := chatAgentNamed(t, s, "Reviewer")
	s.chatPick(reviewer, true)
	*s.draftOf(reviewer.ID) = "one press"
	tt.SetInsets(0, 0, 300, 0) // the keyboard, 300 high
	for i := 0; i < 3; i++ {
		tt.Frame()
	}
	// The bar and the box trade places with a 180 ms hand-off, inert while it plays.
	tt.Advance(300 * time.Millisecond)
	tt.Frame()
	r, ok := tt.Find("Send")
	if !ok {
		t.Fatalf("no Send with the keyboard up: %q", tt.Texts())
	}
	// One press: ClickAt presses and releases; the send acts on the press itself.
	// One press sends, though the keyboard goes as it lands and the box moves: the send acts on
	// the press itself, and the release finds it elsewhere (owner 12-10: 要先释放键盘才能真的点到).
	tt.Press(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	tt.SetInsets(0, 0, 0, 0) // the keyboard hides as the press lands
	tt.Frame()
	tt.Release(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	if got := *s.draftOf(reviewer.ID); got != "" {
		t.Fatalf("the first press did not send; the draft still says %q", got)
	}
	if _, sent := s.sent[reviewer.ID]; !sent {
		t.Fatal("nothing was sent")
	}
}

// Owner 12-11 (thinking 不更新): after a restart no mirror is attached, and a
// working agent's report is a bare phase. The pane read is what carries the
// live glance, so the chat block keeps a thinking line and a tool line that
// move with the agent.
func TestPaneReadGlanceReachesTheChatLine(t *testing.T) {
	known := Activity{TerminalID: "a", Agent: true, Phase: "thinking", Prompt: ptr("do it")}
	read := Activity{
		TerminalID: "a", Agent: true, Mirrorless: true, PaneRead: true, Phase: "thinking",
		Lines:     []string{"⏺ Bash(ls)"},
		Glance:    &Glance{Status: ptr("Forging… (44m 28s · ↓ 55.1k tokens)"), Tools: []string{"Bash(ls)"}},
		UpdatedAt: 5,
	}
	merged := MergeActivity(&known, read)
	v := TurnViewOf(&merged)
	if v.Latest == nil || v.Latest.Text != "Forging… (44m 28s · ↓ 55.1k tokens)" || v.Latest.Tone != "working" {
		t.Fatalf("the pane read's status did not become the thinking line: %+v", v.Latest)
	}
	if len(v.Tools) != 1 || v.Tools[0] != "Bash(ls)" {
		t.Fatalf("the pane read's tool did not reach the line: %v", v.Tools)
	}
	if merged.UpdatedAt != 5 {
		t.Fatalf("the pane read's stamp was dropped: %v", merged.UpdatedAt)
	}
}

// The same seam, in the real chat page: a restart's pane read is what puts the
// thinking line and the tool line in the block.
func TestChatShowsThePaneReadsThinkingLine(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	act := s.Activity["rr-reviewer"]
	act.Mirrorless = true
	act.PaneRead = true
	act.Phase = "thinking"
	act.Glance = &Glance{Status: ptr("Forging… (44m 28s · ↓ 55.1k tokens)"), Tools: []string{"Bash(ls)"}}
	act.Lines = []string{"⏺ Bash(ls)"}
	s.putActivity(act)
	settle(tt)
	if !tt.HasText("Forging… (44m 28s · ↓ 55.1k tokens)") {
		t.Fatalf("the pane read's thinking line is not on the chat page: %q", tt.Texts())
	}
	if !tt.HasText("›_ Bash(ls)") {
		t.Fatalf("the pane read's tool line is not on the chat page: %q", tt.Texts())
	}
}
