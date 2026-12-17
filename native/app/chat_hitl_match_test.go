package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// Owner 12-18 (S24): a reply read in the feed (Reply sent, or Got it) left the Active feed, yet the
// capsule's list still said "replied", and the feed's head said "1 NEED YOU" while the capsule said
// "0 need you · 1 replied". Both now read one list: the waiting and the unread.
func TestCapsuleAndFeedHeadAgreeOnWhatWantsYou(t *testing.T) {
	seen := 90.0
	read := FleetAgent{ID: "read", Name: "Read one", Phase: "replied"}
	unread := FleetAgent{ID: "unread", Name: "Unread one", Phase: "idle"}
	waits := FleetAgent{ID: "waits", Name: "Asks", Phase: "waiting"}
	ws := &FleetWorkspace{ID: "w", Agents: []FleetAgent{read, unread, waits}}
	s := &Store{chatShown: map[string]bool{"unread": true}}
	s.slips.hist = map[string]*slipHist{
		"read":   {records: []source.TurnRecord{{UUID: "r1", Reply: "done", Final: true, EndedAt: 80, SeenAt: &seen}}},
		"unread": {records: []source.TurnRecord{{UUID: "u1", Reply: "also done", Final: true, EndedAt: 85}}},
	}

	if s.p6FaceWants(read) {
		t.Fatal("a read reply still wants the owner in the capsule")
	}
	if !s.p6FaceWants(unread) || !s.p6FaceWants(waits) {
		t.Fatal("the unread reply and the waiting question must stay in the capsule")
	}
	lanes := s.chatStations(ws)
	if got := chatHitlWords(lanes.hitl); got != "1 NEED YOU · 1 REPLIED" {
		t.Fatalf("feed head: %q", got)
	}
	if got := chatHitlWords(nil); got != "" {
		t.Fatalf("nothing wants the owner, yet the head says %q", got)
	}
}

// Owner 12-18 「@agent 不顶用了」: "…出问题了 @手机端看板显示 <screenshot>" went to the waiting pile.
// An @Name further on addresses the agent when the box has none yet; in an agent's own box it is
// only words, and an address in a word ("me@x") is never one.
func TestAnAtFurtherOnAddressesTheAgent(t *testing.T) {
	rows := []whoRow{{ID: "a1", Name: "手机端看板显示"}, {ID: "a2", Name: "Forge"}}
	m := mentionIn("reply 把 agent 清理走了 @手机端看板显示 /tmp/shot.jpg", "", rows)
	if m == nil || m.ID != "a1" || m.Text != "reply 把 agent 清理走了 /tmp/shot.jpg" {
		t.Fatalf("mid-text @: %+v", m)
	}
	if m := mentionIn("看一下这个 @Forge", "", rows); m == nil || m.ID != "a2" || m.Text != "看一下这个" {
		t.Fatalf("@ at the end: %+v", m)
	}
	if m := mentionIn("@Forge 先看", "", rows); m == nil || m.ID != "a2" || m.Text != "先看" {
		t.Fatalf("@ at the start: %+v", m)
	}
	if m := mentionIn("ask @Forge about it", "a1", rows); m != nil {
		t.Fatalf("in an agent's box a later @ took the words away: %+v", m)
	}
	if m := mentionIn("mail me@Forge please", "", rows); m != nil {
		t.Fatalf("an @ inside a word addressed an agent: %+v", m)
	}
	if m := mentionIn("@Nobody here", "", rows); m != nil {
		t.Fatalf("an unknown name addressed an agent: %+v", m)
	}
}

// Owner 12-18 「我感觉把agent状态改错了」: 0.8.104 read "wants you" as the feed's unread, and an agent at
// work keeps its last reply unread while its block stands — so the head said "1 REPLIED" over a
// working agent, and the capsule listed it as "replied". An agent at work does not want the owner.
func TestAWorkingAgentIsNotReplied(t *testing.T) {
	working := FleetAgent{ID: "busy", Name: "Busy", Phase: "thinking"}
	ws := &FleetWorkspace{ID: "w", Agents: []FleetAgent{working}}
	s := &Store{chatShown: map[string]bool{"busy": true}}
	s.slips.hist = map[string]*slipHist{
		"busy": {records: []source.TurnRecord{{UUID: "b1", Reply: "the last answer", Final: true, EndedAt: 85}}},
	}
	if s.p6FaceWants(working) {
		t.Fatal("the capsule lists a working agent as replied")
	}
	lanes := s.chatStations(ws)
	if len(lanes.feed) != 1 {
		t.Fatalf("the working agent left the feed: %+v", lanes)
	}
	if got := chatHitlWords(lanes.hitl); got != "" {
		t.Fatalf("the head counts a working agent: %q", got)
	}
}
