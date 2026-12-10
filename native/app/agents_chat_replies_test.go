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
		recs = append(recs, source.TurnRecord{Prompt: "go", Reply: "reply", EndedAt: float64(i)})
	}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {records: recs}}
	if got := s.chatReplies(a, TurnView{}); len(got) != chatReplyMost {
		t.Fatalf("%d replies, want %d", len(got), chatReplyMost)
	}
}

// The feed shows the prompt that produced each reply, not only the open round's (owner 12-10:
// 怎么只有agent的回复，没有我的prompt交流的来回).
func TestChatRepliesCarryTheirPrompts(t *testing.T) {
	a := FleetAgent{ID: "apps", Phase: "replied"}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {records: []source.TurnRecord{
		{Prompt: "first ask", Reply: "first answer", StartedAt: 10, EndedAt: 20},
		{Prompt: "second ask", Reply: "second answer", StartedAt: 30, EndedAt: 40},
		{Prompt: "<task-notification>", Reply: "a check finished", StartedAt: 50, EndedAt: 60},
	}}}
	got := s.chatReplies(a, TurnView{})
	if len(got) != 3 {
		t.Fatalf("%d replies: %+v", len(got), got)
	}
	if len(got[0].prompts) != 1 || got[0].prompts[0].text != "first ask" {
		t.Fatalf("the first reply lost its prompt: %+v", got[0].prompts)
	}
	if len(got[1].prompts) != 1 || got[1].prompts[0].text != "second ask" {
		t.Fatalf("the second reply lost its prompt: %+v", got[1].prompts)
	}
	if len(got[2].prompts) != 0 {
		t.Fatalf("a background notice became a prompt: %+v", got[2].prompts)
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
	if !sameTexts(got, old, "I found the issue", "The update is ready") {
		t.Fatalf("stale report changed recorded order: %q", replyTexts(got))
	}
	if prompts := s.chatCurrentPrompts(a, "done", turn, got); len(prompts) != 0 {
		t.Fatalf("old prompt repeated after the latest reply: %+v", prompts)
	}
	s.Activity[a.ID] = Activity{Phase: "replied", Prompt: ptr("A differently formatted old prompt"), Reply: ptr("A scraped copy of the old answer"), ReplyStartedAt: 10}
	if got := s.chatReplies(a, TurnViewOf(s.activityOf(a))); !sameTexts(got, old, "I found the issue", "The update is ready") {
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
	if !sameTexts(replies, "Almost", "Yes") || len(replies[1].prompts) != 1 || replies[1].prompts[0].at != start {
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

func TestChatReplyOverflowOpensFromMoreAndMessage(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "apps", Name: "Apps Games"}
	long := strings.Repeat("Build ready.\n", 9) + "Final line"
	replies := []chatReply{
		{text: "The ask was answered", at: 10},
		{text: "First update", at: 20},
		{text: "Second update", at: 30, prompts: []roundPrompt{{text: "the prompt it answers", at: 25}}},
		{text: long, at: 40},
	}
	order := []string{}
	tt := ui.NewTester(func(c *ui.Context) {
		order = order[:0]
		ui.Column(c).Width(320).Gap(4).Children(func() {
			s.chatReplyBubbles(c, InkOf("ink", false), &FleetWorkspace{}, a, replies, 320, func() {
				ui.Text(c, "the new prompt")
			})
		})
	}, 390, 844)
	settle(tt)
	if tt.HasText(replies[0].text) || !tt.HasText(replies[1].text) || !tt.HasText(replies[2].text) {
		t.Fatalf("collapsed replies: %q", tt.Texts())
	}
	// Every reply stands under its own prompt, and the open round's prompt comes last.
	texts := strings.Join(tt.Texts(), "|")
	if !(strings.Index(texts, "First update") < strings.Index(texts, "the prompt it answers") &&
		strings.Index(texts, "the prompt it answers") < strings.Index(texts, "Second update") &&
		strings.Index(texts, "Second update") < strings.Index(texts, "the new prompt")) {
		t.Fatalf("the prompts are not above their replies: %q", tt.Texts())
	}
	must(t, tt.Click("More"))
	settle(tt)
	if !tt.HasText(replies[0].text) || !tt.HasText("Less") {
		t.Fatalf("expanded replies: %q", tt.Texts())
	}
	must(t, tt.Click("Less"))
	settle(tt)
	// A single long reply opens from its own body.
	replies = []chatReply{{text: long, at: 40}}
	settle(tt)
	settle(tt)
	must(t, tt.Click("Reply 1 of 1 from Apps Games"))
	settle(tt)
	if s.chatReplyOpen != a.ID || !tt.HasText("Less") {
		t.Fatalf("message did not expand its reply: %q", tt.Texts())
	}
}
