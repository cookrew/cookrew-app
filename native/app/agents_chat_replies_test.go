package app

import (
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func replyTexts(rs []chatReply) []string {
	out := make([]string, len(rs))
	for i, r := range rs {
		out[i] = r.text
	}
	return out
}

func sameTexts(got []chatReply, want ...string) bool {
	return strings.Join(replyTexts(got), "|") == strings.Join(want, "|")
}

// A cookrew ask's answer stays in the feed when a monitor wakes the agent for another turn
// (owner 12-10: Apps Games answered, the ACTIVE view showed only the later monitoring turn).
func TestChatRepliesSurviveMonitorTurns(t *testing.T) {
	a := FleetAgent{ID: "apps", Phase: "thinking"}
	seen, start := 25.0, 30.0 // a woken turn keeps its old start: the records after it are done
	s := &Store{Activity: map[string]Activity{a.ID: {Phase: "thinking", TurnStartedAt: &start}}}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Reply: "old update", StartedAt: 5, EndedAt: 10},
		{Reply: "last acknowledged update", SeenAt: &seen, StartedAt: 15, EndedAt: 20},
		{Prompt: "[from: Teammate] Any updates?", Reply: "The ask was answered", StartedAt: 30, EndedAt: 35},
		{Prompt: "<task-notification>", Reply: "The first check finished", StartedAt: 30, EndedAt: 45},
		{Prompt: "<task-notification>", Reply: "Text before a tool call", UUID: "u", StartedAt: 50},
	}}}
	working := TurnView{Latest: said("Working…", "working")}
	if got := s.chatReplies(a, working); !sameTexts(got, "The ask was answered", "The first check finished") {
		t.Fatalf("replies while working = %q", replyTexts(got))
	}
	// The fleet can still say replied while the turn works: a status is no reply.
	a.Phase = "replied"
	if got := s.chatReplies(a, working); !sameTexts(got, "The ask was answered", "The first check finished") {
		t.Fatalf("a status line became a reply: %q", replyTexts(got))
	}
	// Done before the ledger caught up: the live reply stands for the open tail, once.
	s.Activity[a.ID] = Activity{Phase: "replied", ReplyStartedAt: 50, Prompt: ptr("<task-notification>")}
	done := TurnView{Latest: said("The second check is ready", "done")}
	if got := s.chatReplies(a, done); !sameTexts(got, "The ask was answered", "The first check finished", "The second check is ready") {
		t.Fatalf("finished turn duplicated or lost: %q", replyTexts(got))
	}
}

// A ledger never read gives its newest replies, not its whole history.
func TestChatRepliesAreBounded(t *testing.T) {
	a := FleetAgent{ID: "x", Phase: "idle"}
	var recs []source.TurnRecord
	for i := 0; i < 60; i++ {
		recs = append(recs, source.TurnRecord{Prompt: "<task-notification>", Reply: "reply", EndedAt: float64(i)})
	}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {records: recs}}
	if got := s.chatReplies(a, TurnView{}); len(got) != chatReplyMost {
		t.Fatalf("%d replies, want %d", len(got), chatReplyMost)
	}
}

// The feed shows the prompts and replies of the current round without replaying prior rounds.
func TestChatRepliesCarryTheirPrompts(t *testing.T) {
	a := FleetAgent{ID: "apps", Phase: "replied"}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "first ask", Reply: "first answer", StartedAt: 10, EndedAt: 20},
		{Prompt: "second ask", Reply: "second answer", StartedAt: 30, EndedAt: 40},
		{Prompt: "<task-notification>", Reply: "a check finished", StartedAt: 50, EndedAt: 60},
	}}}
	got := s.chatReplies(a, TurnView{})
	if !sameTexts(got, "second answer", "a check finished") {
		t.Fatalf("replies in the current round: %q", replyTexts(got))
	}
	if len(got[0].prompts) != 1 || got[0].prompts[0].text != "second ask" {
		t.Fatalf("the current reply lost its prompt: %+v", got[0].prompts)
	}
	if len(got[1].prompts) != 0 {
		t.Fatalf("a background notice became a prompt: %+v", got[1].prompts)
	}
}

func TestChatRepliesIgnoreAnOlderActivityReport(t *testing.T) {
	a := FleetAgent{ID: "apps", Phase: "replied"}
	old := "The phone is connected."
	s := &Store{Activity: map[string]Activity{a.ID: {Phase: "replied", Prompt: ptr("Ready"), Reply: &old}}}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "Ready", Reply: old, StartedAt: 10, EndedAt: 20, UUID: "first", Final: true},
		{Prompt: "Try the other site", Reply: "I found the issue", StartedAt: 30, EndedAt: 40, UUID: "second", Final: true},
		{Prompt: "<task-notification>", Reply: "The update is ready", StartedAt: 50, EndedAt: 60, UUID: "notice", Final: true},
	}}}
	turn := TurnViewOf(s.activityOf(a))
	got := s.chatReplies(a, turn)
	if !sameTexts(got, "I found the issue", "The update is ready") {
		t.Fatalf("stale report changed recorded order: %q", replyTexts(got))
	}
	if prompts := s.chatCurrentPrompts(a, "done", turn, got); len(prompts) != 0 {
		t.Fatalf("old prompt repeated after the latest reply: %+v", prompts)
	}
	s.Activity[a.ID] = Activity{Phase: "replied", Prompt: ptr("A differently formatted old prompt"), Reply: ptr("A scraped copy of the old answer"), ReplyStartedAt: 10}
	if got := s.chatReplies(a, TurnViewOf(s.activityOf(a))); !sameTexts(got, "I found the issue", "The update is ready") {
		t.Fatalf("older screen text resurfaced: %q", replyTexts(got))
	}
}

func TestChatRepliesKeepUnansweredPromptsOffLaterReplies(t *testing.T) {
	a := FleetAgent{ID: "apps", Phase: "replied"}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "Stop this", StartedAt: 10, EndedAt: 20, UUID: "first", Final: true},
		{Prompt: "<task-notification>", Reply: "Background check finished", StartedAt: 30, EndedAt: 40, UUID: "notice", Final: true},
	}}}
	got := s.chatReplies(a, TurnView{})
	if !sameTexts(got, "Background check finished") || len(got[0].prompts) != 0 {
		t.Fatalf("an unanswered prompt was paired with a background reply: %+v", got)
	}
}

func TestChatCurrentPromptsKeepRepeatedQuestionInNewTurn(t *testing.T) {
	a := FleetAgent{ID: "apps", Phase: "thinking"}
	start := 30.0
	s := &Store{Activity: map[string]Activity{a.ID: {Phase: "thinking", TurnStartedAt: &start}}}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "Ready?", Reply: "Almost", StartedAt: 10, EndedAt: 20, UUID: "first", Final: true},
		{Prompt: "Ready?", StartedAt: 30, EndedAt: 30, UUID: "next"},
	}}}
	turn := TurnViewOf(s.activityOf(a))
	got := s.chatCurrentPrompts(a, "working", turn, s.chatReplies(a, turn))
	if len(got) != 1 || got[0].text != "Ready?" || got[0].at != start {
		t.Fatalf("the new round lost its repeated prompt: %+v", got)
	}
	a.Phase = "replied"
	s.Activity[a.ID] = Activity{Phase: "replied", ReplyStartedAt: start, Prompt: ptr("Ready?"), Reply: ptr("Yes")}
	replies := s.chatReplies(a, TurnViewOf(s.activityOf(a)))
	if !sameTexts(replies, "Yes") || len(replies[0].prompts) != 1 || replies[0].prompts[0].at != start {
		t.Fatalf("the latest answer lost its repeated prompt: %+v", replies)
	}
}

func TestChatCurrentPromptsSurvivePartialOutput(t *testing.T) {
	a := FleetAgent{ID: "apps", Phase: "thinking"}
	start := 30.0
	s := &Store{Activity: map[string]Activity{a.ID: {Phase: "thinking", TurnStartedAt: &start}}}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "Review this", StartedAt: start, EndedAt: 50, Reply: "Checking…", UUID: "open"},
	}}}
	s.slips.heard = map[string]*slipHeard{a.ID: {prompts: []roundPrompt{{text: "Check the edge cases too", at: 40}}}}
	turn := TurnViewOf(s.activityOf(a))
	replies := s.chatReplies(a, turn)
	got := s.chatCurrentPrompts(a, "working", turn, replies)
	if len(replies) != 0 || len(got) != 2 || got[0].text != "Review this" || got[1].text != "Check the edge cases too" {
		t.Fatalf("partial output interrupted the prompt sequence: %+v / %+v", replies, got)
	}
}

func TestChatClearsThePreviousRoundWhenWorkStarts(t *testing.T) {
	a := FleetAgent{ID: "agent", Phase: "replied"}
	base := 1_700_000_000_000.0
	s := &Store{Activity: map[string]Activity{}}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "Previous prompt", Reply: "Previous reply", StartedAt: base + 10, EndedAt: base + 20, UUID: "old", Final: true},
	}}}
	previous := s.chatReplies(a, TurnView{})
	if !sameTexts(previous, "Previous reply") {
		t.Fatalf("a reply vanished before there was new work: %q", replyTexts(previous))
	}
	start, more, oldStart := base+30, base+40, base+10
	hear := func(act Activity) {
		s.Activity[a.ID] = act
		s.slipHeardActivity(act)
	}
	hear(Activity{TerminalID: a.ID, Phase: "thinking", Prompt: ptr("Previous prompt"), TurnStartedAt: &oldStart})
	hear(Activity{TerminalID: a.ID, Phase: "replied", Prompt: ptr("Previous prompt"), ReplyStartedAt: oldStart})
	a.Phase = "thinking"
	hear(Activity{TerminalID: a.ID, Phase: "thinking", Prompt: ptr("New prompt"), TurnStartedAt: &start})
	if got := s.chatReplies(a, TurnViewOf(s.activityOf(a))); len(got) != 0 {
		t.Fatalf("the reply before Working survived: %q", replyTexts(got))
	}
	hear(Activity{TerminalID: a.ID, Phase: "thinking", Prompt: ptr("An addition"), TurnStartedAt: &more})
	turn := TurnViewOf(s.activityOf(a))
	prompts := s.chatCurrentPrompts(a, "working", turn, s.chatReplies(a, turn))
	if len(prompts) != 2 || prompts[0].text != "New prompt" || prompts[1].text != "An addition" {
		t.Fatalf("this round's prompts = %+v", prompts)
	}
}

func TestChatMonitorWakeStartsANewActiveSpan(t *testing.T) {
	a := FleetAgent{ID: "agent", Phase: "replied"}
	base := 1_700_000_000_000.0
	s := &Store{Activity: map[string]Activity{}}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "The ask", Reply: "The answer", StartedAt: base + 10, EndedAt: base + 20, UUID: "ask", Final: true},
	}}}
	s.slipHeardActivity(Activity{TerminalID: a.ID, Phase: "replied", Prompt: ptr("The ask"), ReplyStartedAt: base + 10})
	a.Phase = "thinking"
	s.slipHeardActivity(Activity{TerminalID: a.ID, Phase: "thinking", Prompt: ptr("<task-notification>wake</task-notification>")})
	if got := s.chatReplies(a, TurnView{}); len(got) != 0 {
		t.Fatalf("the reply from the previous idle span stayed active: %q", replyTexts(got))
	}
}

func TestChatMonitorWakeDoesNotReplayPrompt(t *testing.T) {
	s := &Store{}
	start := 10.0
	s.slipHeardActivity(Activity{TerminalID: "a", Phase: "thinking", Prompt: ptr("Ready?"), TurnStartedAt: &start})
	s.slipHeardActivity(Activity{TerminalID: "a", Phase: "replied", Prompt: ptr("Ready?")})
	s.slipHeardActivity(Activity{TerminalID: "a", Phase: "thinking", Prompt: ptr("Ready?"), TurnStartedAt: &start})
	got := s.slips.heard["a"].prompts
	if len(got) != 1 || got[0].at != start {
		t.Fatalf("the monitor wake replayed the old input: %+v", got)
	}
}

// Each bubble folds on its own: a long reply's More opens that reply alone, a press on the
// bubble folds it again, and a reply that fits its four lines offers nothing (owner 12-11).
func TestEachChatBubbleFoldsOnItsOwn(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "apps", Name: "Apps Games"}
	long := strings.Repeat("Build ready.\n", 9) + "Final line"
	other := strings.Repeat("Second long reply.\n", 8) + "Its last line"
	replies := []chatReply{
		{text: "The ask was answered", at: 10},
		{text: "First update", at: 20},
		{text: "Second update", at: 30, prompts: []roundPrompt{{text: "the prompt it answers", at: 25}}},
		{text: long, at: 40},
	}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Width(320).Gap(4).Children(func() {
			s.chatReplyBubbles(c, InkOf("ink", false), &FleetWorkspace{}, a, replies, 320, func() {
				ui.Text(c, "the new prompt")
			})
		})
	}, 390, 844)
	settle(tt)
	// Every unread reply is in the feed: folding is each bubble's own now.
	for _, r := range replies {
		if !tt.HasText(r.text) {
			t.Fatalf("a reply left the feed: %q", tt.Texts())
		}
	}
	texts := strings.Join(tt.Texts(), "|")
	if !(strings.Index(texts, "First update") < strings.Index(texts, "the prompt it answers") &&
		strings.Index(texts, "the prompt it answers") < strings.Index(texts, "Second update") &&
		strings.Index(texts, "Second update") < strings.Index(texts, "the new prompt")) {
		t.Fatalf("the prompts are not above their replies: %q", tt.Texts())
	}
	// Only the long reply runs past four lines, so only it folds (its own label says so).
	for _, short := range []string{"Reply 1 of 4", "Reply 2 of 4", "Reply 3 of 4"} {
		if _, ok := tt.Find(short + " from Apps Games"); ok {
			t.Fatalf("a reply that fits four lines folded: %s: %q", short, tt.Texts())
		}
	}
	if _, ok := tt.Find("Reply 4 of 4 from Apps Games"); !ok {
		t.Fatalf("the long reply offered no fold: %q", tt.Texts())
	}
	must(t, tt.Click("Reply 4 of 4 from Apps Games"))
	settle(tt)
	if !tt.HasText("Show less") || !s.chatBubbleOpen[a.ID][chatBubbleKey{kind: chatAnswerBubble, at: 40, text: long}] {
		t.Fatalf("the long reply did not open on its own: %q", tt.Texts())
	}
	// A second press on the bubble folds it again, alone.
	must(t, tt.Click("Reply 4 of 4 from Apps Games"))
	settle(tt)
	if tt.HasText("Show less") {
		t.Fatalf("the long reply did not fold again: %q", tt.Texts())
	}
	// A single long reply opens from its own body too.
	replies = []chatReply{{text: other, at: 50}}
	settle(tt)
	settle(tt)
	must(t, tt.Click("Reply 1 of 1 from Apps Games"))
	settle(tt)
	if !tt.HasText("Show less") {
		t.Fatalf("a single long reply did not open: %q", tt.Texts())
	}
}

// Two long replies fold apart: opening the first leaves the second folded.
func TestTwoLongRepliesFoldApart(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "apps", Name: "Apps Games"}
	first := strings.Repeat("First long reply.\n", 8) + "First end"
	second := strings.Repeat("Second long reply.\n", 8) + "Second end"
	replies := []chatReply{{text: first, at: 10}, {text: second, at: 20}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Width(320).Gap(4).Children(func() {
			s.chatReplyBubbles(c, InkOf("ink", false), &FleetWorkspace{}, a, replies, 320, func() {})
		})
	}, 390, 844)
	settle(tt)
	must(t, tt.Click("Reply 1 of 2 from Apps Games"))
	settle(tt)
	if !s.chatBubbleOpen[a.ID][chatBubbleKey{kind: chatAnswerBubble, at: 10, text: first}] {
		t.Fatalf("the first reply did not open")
	}
	if s.chatBubbleOpen[a.ID][chatBubbleKey{kind: chatAnswerBubble, at: 20, text: second}] {
		t.Fatalf("the second reply opened with the first")
	}
}

// A long prompt folds at six lines on its own, and a press on it opens it.
func TestALongPromptFoldsOnItsOwn(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "apps", Name: "Apps Games"}
	long := strings.Repeat("A long prompt line.\n", 8) + "Its end"
	replies := []chatReply{{text: "Okay", at: 10, prompts: []roundPrompt{{text: long, at: 5}}}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Width(320).Gap(4).Children(func() {
			s.chatReplyBubbles(c, InkOf("ink", false), &FleetWorkspace{}, a, replies, 320, func() {})
		})
	}, 390, 844)
	settle(tt)
	if _, ok := tt.Find("Prompt from You"); !ok {
		t.Fatalf("a long prompt offered no fold: %q", tt.Texts())
	}
	must(t, tt.Click("Prompt from You"))
	settle(tt)
	if !tt.HasText("Show less") {
		t.Fatalf("the long prompt did not open: %q", tt.Texts())
	}
}

// On a phone-sized feed, opening a long reply scrolls its own Show less into sight, and a finger tap
// there folds it again (owner 12-11: less 在原生移动端 app 没有触发缩回).
func TestPhoneBubbleRevealsAndFoldsItsLess(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	s.p6.faceAt = func() float64 { return 0 }
	tt.SetSize(390, 844)
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse, ReduceMotion: true})
	atRest(t, s, tt)
	var target *FleetAgent
	for i := range s.openWorkspace().Agents {
		if s.openWorkspace().Agents[i].Name == "Checker" {
			target = &s.openWorkspace().Agents[i]
		}
	}
	if target == nil {
		t.Skip("no Checker in the fixture")
	}
	target.Phase = "replied"
	long := strings.Repeat("A long line of the reply.\n", 12) + "END OF REPLY"
	if s.slips.hist == nil {
		s.slips.hist = map[string]*slipHist{}
	}
	h := s.slips.hist[target.ID]
	if h == nil {
		h = &slipHist{}
		s.slips.hist[target.ID] = h
	}
	h.records = []source.TurnRecord{{Prompt: "do it", Reply: long, StartedAt: 1, EndedAt: 2, UUID: "u", Final: true}}
	s.update(func() {})
	settle(tt)
	settle(tt)
	label := ""
	for _, m := range tt.Texts() {
		if strings.HasPrefix(m, "Reply ") && strings.HasSuffix(m, "from Checker") {
			label = m
		}
	}
	if label == "" {
		t.Fatalf("no reply bubble on the phone feed: %q", tt.Texts())
	}
	must(t, tt.Click(label))
	settle(tt)
	lr, ok := tt.Find("Show less")
	if !ok || lr.W <= 0 || lr.H <= 0 {
		t.Fatalf("Show less is out of the feed's sight after opening: %+v %v", lr, ok)
	}
	tt.FingerDown(lr.X+lr.W/2, lr.Y+lr.H/2)
	tt.FingerUp(lr.X+lr.W/2, lr.Y+lr.H/2)
	settle(tt)
	if tt.HasText("Show less") {
		t.Fatalf("a finger on Show less did not fold the reply: %q", tt.Texts())
	}
}

// A STOPPED TURN KEEPS ITS PROMPT IN THE FEED (QA 0.8.207): Esc or a room's Stop ends the turn with
// no reply, so no reply bubble carries its prompt; the block still shows what was asked.
func TestChatStoppedTurnKeepsItsPrompt(t *testing.T) {
	a := FleetAgent{ID: "t-1", Name: "Claude", Phase: "idle"}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{
		{Prompt: "earlier", Reply: "done earlier", StartedAt: 1, EndedAt: 2, UUID: "u1", Final: true},
		{Prompt: "say PONG-STOP", StartedAt: 3, EndedAt: 4, UUID: "u2", Final: true, Outcome: "interrupted"},
	}}}
	got := s.chatCurrentPrompts(a, "done", TurnView{}, nil)
	if len(got) != 1 || got[0].text != "say PONG-STOP" {
		t.Fatalf("the stopped turn's prompt: %+v", got)
	}
	// An answered turn is carried by its reply bubble, not drawn again here.
	s.slips.hist[a.ID].records = s.slips.hist[a.ID].records[:1]
	if got := s.chatCurrentPrompts(a, "done", TurnView{}, nil); len(got) != 0 {
		t.Fatalf("an answered turn's prompt drawn again: %+v", got)
	}
}

// WORDS TAKEN INTO A RUNNING TURN KEEP THEIR BUBBLE (QA 0.8.215 DURING-BASH): the reply stands under
// the turn's own prompt AND the member's words typed into it, each under its speaker.
func TestChatWordsTakenIntoARunningTurnKeepTheirBubble(t *testing.T) {
	a := FleetAgent{ID: "t-1", Name: "Claude", Phase: "replied"}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{
		{Prompt: "用 bash 跑 seq 1 120", Reply: "DURING-BASH", StartedAt: 100, EndedAt: 200, UUID: "u1", Final: true},
	}}}
	s.loose.taken = []source.LooseTake{
		{TerminalID: a.ID, At: 50, Texts: []string{"earlier, its own turn"}, Who: []string{"qa-b"}},
		{TerminalID: a.ID, At: 150, Texts: []string{"只回复 DURING-BASH"}, Who: []string{"qa-b"}},
	}
	replies := s.chatReplies(a, TurnView{})
	if len(replies) != 1 {
		t.Fatalf("replies %+v", replies)
	}
	var said []string
	for _, p := range replies[0].prompts {
		said = append(said, p.who+"|"+p.text)
	}
	if len(said) != 2 || said[0] != "|用 bash 跑 seq 1 120" || said[1] != "qa-b|只回复 DURING-BASH" {
		t.Fatalf("the reply's prompts %q", said)
	}
}

// A WORKING AGENT'S LINE DOES NOT COME AND GO (QA 0.8.218: a status line that came and went every
// few seconds moved Stop ~23 px, so presses missed). The one line under its prompt is always there,
// and one line tall whatever it says.
func TestChatWorkingLineKeepsItsPlace(t *testing.T) {
	a := FleetAgent{ID: "t-1", Name: "Credit Check", Phase: "thinking"}
	s := &Store{}
	k := InkOf("", false)
	markAt := func(turn TurnView) float32 {
		tt := ui.NewTester(func(c *ui.Context) {
			RegisterFonts()
			ui.Column(c).Width(600).Children(func() {
				s.chatLiveLine(c, k, a, turn, 600)
				ui.Text(c, "MARK").Key("mark")
			})
		}, 700, 400)
		tt.Frame()
		r, ok := tt.Find("MARK")
		if !ok {
			t.Fatalf("no mark: %q", tt.Texts())
		}
		return r.Y
	}
	quiet := markAt(TurnView{})
	said := markAt(TurnView{Latest: &Latest{Text: "Beaming_ (50s · 96 tokens)", Tone: "working"}})
	long := markAt(TurnView{Latest: &Latest{Text: strings.Repeat("Reading every file of the repository. ", 12), Tone: "working"}, Tools: []string{"Bash go test ./..."}})
	if quiet != said || quiet != long {
		t.Fatalf("what stands under a working line moves: %v quiet, %v said, %v with a long line", quiet, said, long)
	}
	if got := s.chatLiveWords(a, TurnView{}); got != "Working…" {
		t.Fatalf("a quiet turn's line reads %q", got)
	}
	if got := s.chatLiveWords(a, TurnView{Latest: &Latest{Text: "Reviewing… (38s)", Tone: "working"}, Tools: []string{"Bash git diff"}}); got != "Reviewing… (38s) · Bash git diff" {
		t.Fatalf("the line reads %q", got)
	}
}

// A prompt opened shows all its lines: it stopped at twelve, with "Show less" under them.
func TestAnOpenedPromptShowsAllItsLines(t *testing.T) {
	s, _, tt, _, a := phoneWithReply(t)
	const lines = 40
	long := strings.TrimSpace(strings.Repeat("One line of the ask.\n", lines))
	s.slips.hist[a.ID].records = []source.TurnRecord{{Prompt: long, Reply: heldReply, StartedAt: 1, EndedAt: 2, UUID: "u", Final: true}}
	settle(tt)
	must(t, tt.Click("Prompt from You"))
	settle(tt)
	r, ok := tt.Find(long)
	if !ok || !tt.HasText("Show less") || r.H < lines*chatBubbleFontSize {
		t.Fatalf("%v tall for %d lines (%v)", r.H, lines, ok)
	}
}
