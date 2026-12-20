package app

import (
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// roomSpeakerFeed draws one agent's round of prompts as the chat feed does, and gives its texts.
func roomSpeakerFeed(t *testing.T, s *Store, ws *FleetWorkspace, a FleetAgent, prompts []roundPrompt, name string) string {
	t.Helper()
	replies := []chatReply{{text: "Okay", at: 10, prompts: prompts}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Width(700).Gap(4).Children(func() {
			s.chatReplyBubbles(c, InkOf("ink", false), ws, a, replies, 700, func() {})
		})
	}, 900, 500)
	settle(tt)
	shot(t, tt, name)
	return strings.Join(tt.Texts(), "\n")
}

// A ROOM'S PROMPT BUBBLES NAME THEIR SPEAKER (L452): the owner's words read as the owner's on a
// member's screen, a member's @ reads as theirs on both, the viewer's own as You, and an agent's
// prompt keeps the agent.
func TestRoomPromptBubblesNameTheirSpeaker(t *testing.T) {
	claude := FleetAgent{ID: "claude", Name: "Claude", Harness: "claude"}
	helper := FleetAgent{ID: "helper", Name: "Helper", Harness: "claude"}
	ws := &FleetWorkspace{Agents: []FleetAgent{claude, helper}}
	// The member's "@Claude 帮我跑一下测试" with nothing waiting: a handover of one, under their id.
	taken := []source.LooseTake{{TerminalID: claude.ID, At: 1, Texts: []string{"帮我跑一下测试"}, Who: []string{"qa-b"}}}

	// The member's room app is a Store of its own with no account signed in: who it is comes from
	// the app around it (roomMember.me), as on the console and the desktop.
	member := &Store{loose: loosePile{taken: taken}}
	member.member = &roomMember{owner: "qa-a", me: func() string { return "qa-b" }}

	owner := &Store{loose: loosePile{taken: taken}}
	owner.account.status.Username = "qa-a"

	memberSaid := "qa-b: 帮我跑一下测试"
	ownerSaid := "看一下日志"

	for _, v := range []struct {
		name      string
		s         *Store
		ownerHead string
		memberHd  string
	}{
		{"member's screen", member, "qa-a", "You"},
		{"owner's screen", owner, "You", "qa-b"},
	} {
		ps := append(v.s.loosePrompts(claude, roundPrompt{text: ownerSaid, at: 2}), v.s.loosePrompts(claude, roundPrompt{text: memberSaid, at: 3})...)
		if len(ps) != 2 || ps[1].text != "帮我跑一下测试" || ps[1].who != "qa-b" {
			t.Fatalf("%s: prompts %+v", v.name, ps)
		}
		if _, who := v.s.promptSpeaker(ws, ps[0]); who != strings.TrimPrefix(v.ownerHead, "You") {
			t.Fatalf("%s: the owner's prompt is from %q", v.name, who)
		}
		if _, who := v.s.promptSpeaker(ws, ps[1]); who != strings.TrimPrefix(v.memberHd, "You") {
			t.Fatalf("%s: the member's prompt is from %q", v.name, who)
		}
		texts := roomSpeakerFeed(t, v.s, ws, claude, ps, "room-speaker-"+strings.ReplaceAll(v.name, " ", "-")+".png")
		for _, head := range []string{v.ownerHead, v.memberHd} {
			if !strings.Contains(texts, head) {
				t.Fatalf("%s: no %q over a prompt: %q", v.name, head, texts)
			}
		}
		if strings.Contains(texts, "qa-b: ") {
			t.Fatalf("%s: the speaker stayed in the words: %q", v.name, texts)
		}
		if v.s == member && strings.Count(texts, "You") != 1 {
			t.Fatalf("%s: the owner's prompt still reads You: %q", v.name, texts)
		}
	}

	// A room's ask of its agent ("who: words" lines) splits on the room's people.
	ps := owner.loosePrompts(claude, roundPrompt{text: "qa-b: 先看测试\nqa-a: 再看日志", at: 4})
	if len(ps) != 2 || ps[0].who != "qa-b" || ps[0].text != "先看测试" || ps[1].who != "qa-a" {
		t.Fatalf("room lines %+v", ps)
	}

	// An agent's prompt keeps the asking agent.
	ps = owner.loosePrompts(helper, roundPrompt{text: "[from: Claude] 帮我看一下", at: 5})
	if from, who := owner.promptSpeaker(ws, ps[0]); len(ps) != 1 || from == nil || from.Name != "Claude" || who != "" {
		t.Fatalf("an agent's prompt lost its agent: %+v", ps)
	}
	if texts := roomSpeakerFeed(t, owner, ws, helper, ps, "room-speaker-agent.png"); !strings.Contains(texts, "Claude") {
		t.Fatalf("no Claude over its prompt: %q", texts)
	}

	// At home nothing changes: a prompt reads as the one person's, its words as said.
	home := &Store{}
	home.account.status.Username = "qa-a"
	ps = home.loosePrompts(claude, roundPrompt{text: "qa-b: 帮我跑一下测试", at: 6})
	if len(ps) != 1 || ps[0].text != "qa-b: 帮我跑一下测试" || ps[0].who != "" {
		t.Fatalf("a home prompt was split on a name: %+v", ps)
	}
}

// A SHARED CARD'S FULL VIEW NAMES WHO SAID EACH PROMPT (L452 live walk on 0.8.195): a member's @
// reached the agent as an Active-board handover, so its turn has no room mark; it read "@owner"
// with the "who: " prefix in the words. Now it reads under its speaker, the words alone.
func TestRoomFullViewTurnNamesItsSpeaker(t *testing.T) {
	claude := &FleetAgent{ID: "claude", Name: "Claude", Harness: "claude"}
	member := &Store{loose: loosePile{taken: []source.LooseTake{{TerminalID: claude.ID, At: 1, Texts: []string{"只回复 PONG-B3"}, Who: []string{"qa-b-27b918"}}}}}
	member.member = &roomMember{owner: "qa-a-27b918", me: func() string { return "qa-b-27b918" }}
	// Every turn on a shared card has facts; one with no room mark is tagged as the owner's.
	room := p7RowRoom{Facts: &p7TurnRoomFacts{Tag: "@qa-a-27b918"}, Names: []string{"qa-a-27b918"}}

	type drawn struct{ words, tag, who string }
	said := func(s *Store, prompt string) ([]drawn, bool) {
		var out []drawn
		ok := s.roomTurnSaid(claude, prompt, nil, room, func(words, tag, who string) { out = append(out, drawn{words, tag, who}) })
		return out, ok
	}
	got, ok := said(member, "qa-b-27b918: 只回复 PONG-B3")
	if !ok || len(got) != 1 || got[0] != (drawn{"只回复 PONG-B3", "@qa-b-27b918", "qa-b-27b918"}) {
		t.Fatalf("the member's handover drew %+v (%v)", got, ok)
	}
	// Not in this window's handovers: the line still names a person the room knows.
	got, ok = said(member, "qa-b-27b918: 先看测试\nqa-a-27b918: 再看日志")
	if !ok || len(got) != 2 || got[0].tag != "@qa-b-27b918" || got[1] != (drawn{"再看日志", "@qa-a-27b918", "qa-a-27b918"}) {
		t.Fatalf("room lines drew %+v (%v)", got, ok)
	}
	// The owner's own words, typed at the agent, keep the turn's one bubble under the owner's tag.
	if got, ok := said(member, "我是 A，请只回复 PONG-A3"); ok {
		t.Fatalf("the owner's plain prompt was split: %+v", got)
	}
	// A member may take back their own waiting word, never the owner's.
	if !member.looseMayDrop(source.LooseWord{ID: 1, Who: "qa-b-27b918"}) || member.looseMayDrop(source.LooseWord{ID: 2, Who: "qa-a-27b918"}) {
		t.Fatal("the member's own word is not theirs to take back")
	}
}

// A MEMBER'S NEW AGENT STARTS ON THEIR WORDS (L452, make path, QA on 0.8.215): the room's maker signs
// the first prompt "member: words" (loose-words.ts · firstPromptOf) with no handover recorded. It reads
// as the member's on both screens: You on theirs, their id on the owner's, never the owner's.
func TestRoomMemberMadeAgentFirstPromptIsTheirs(t *testing.T) {
	made := FleetAgent{ID: "made", Name: "Login", Harness: "claude", MadeBy: "qa-b-27b918"}
	wss := []FleetWorkspace{{ID: "w", Agents: []FleetAgent{made}}}
	on := func(s *Store) *Store {
		s.Machines = []Machine{{Local: true, Snapshot: &FleetSnapshot{Workspaces: wss}}}
		s.open = "w"
		return s
	}
	member := on(&Store{})
	member.member = &roomMember{owner: "qa-a-27b918", me: func() string { return "qa-b-27b918" }}
	owner := on(&Store{})
	owner.account.status.Username = "qa-a-27b918"
	ws := &wss[0]
	for _, v := range []struct {
		name string
		s    *Store
		want string
	}{{"member's screen", member, ""}, {"owner's screen", owner, "qa-b-27b918"}} {
		ps := v.s.loosePrompts(made, roundPrompt{text: "qa-b-27b918: 写个登录页", at: 1})
		if len(ps) != 1 || ps[0].text != "写个登录页" || ps[0].who != "qa-b-27b918" {
			t.Fatalf("%s: prompts %+v", v.name, ps)
		}
		if from, who := v.s.promptSpeaker(ws, ps[0]); from != nil || who != v.want {
			t.Fatalf("%s: the first prompt is from %q, want %q", v.name, who, v.want)
		}
	}
}

// A MEMBER-MADE AGENT'S FULL VIEW (L452, 0.8.218): not the room's own card, so its turns carry no
// room facts; a member's prompt still reads under its speaker, the "who: " gone from its words.
func TestRoomFullViewOfAMemberMadeAgent(t *testing.T) {
	made := FleetAgent{ID: "made", Name: "Credit Check", Harness: "claude", MadeBy: "qa-b-27b918"}
	wss := []FleetWorkspace{{ID: "w", Agents: []FleetAgent{made}}}
	member := &Store{open: "w", Machines: []Machine{{Local: true, Snapshot: &FleetSnapshot{Workspaces: wss}}}}
	member.member = &roomMember{owner: "qa-a-27b918", me: func() string { return "qa-b-27b918" }}
	type drawn struct{ words, tag, who string }
	var got []drawn
	ok := member.roomTurnSaid(&made, "qa-b-27b918: 用 Bash 工具前台运行 sleep 90", nil, p7RowRoom{}, func(w, tag, who string) { got = append(got, drawn{w, tag, who}) })
	if !ok || len(got) != 1 || got[0] != (drawn{"用 Bash 工具前台运行 sleep 90", "@qa-b-27b918", "qa-b-27b918"}) {
		t.Fatalf("drew %+v (%v)", got, ok)
	}
	// The owner's bare words stay the one bubble the caller draws.
	if member.roomTurnSaid(&made, "只回复 CREDIT-218", nil, p7RowRoom{}, func(string, string, string) {}) {
		t.Fatal("the owner's bare prompt was split")
	}
	// At home nothing is split on a name.
	home := &Store{}
	if home.roomTurnSaid(&made, "qa-b-27b918: words", nil, p7RowRoom{}, func(string, string, string) {}) {
		t.Fatal("a home prompt was split on a name")
	}
}
