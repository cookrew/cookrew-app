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
		{Prompt: "<task-notification>", Reply: "Text before a tool call", UUID: "u", StartedAt: 28},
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
	s.Activity[a.ID] = Activity{Phase: "replied"}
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
