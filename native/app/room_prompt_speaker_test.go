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

	member := &Store{loose: loosePile{taken: taken}}
	member.account.status.Username = "qa-b"
	member.member = &roomMember{owner: "qa-a"}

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
