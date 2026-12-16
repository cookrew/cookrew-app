package app

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// roomSource is the fixture's machine with a room's chat: what is said and who is @'d.
type roomSource struct {
	*deepSource
	mu       sync.Mutex
	entries  []source.RoomLogEntry
	mentions [][2]string
}

func (r *roomSource) RoomLogList(_ context.Context, _ string, _ int) ([]source.RoomLogEntry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]source.RoomLogEntry(nil), r.entries...), nil
}

func (r *roomSource) RoomLogSay(_ context.Context, _ string, text string) (source.RoomLogEntry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	e := source.RoomLogEntry{ID: int64(len(r.entries) + 1), At: float64(time.Now().UnixMilli()), Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: text}
	r.entries = append(r.entries, e)
	return e, nil
}

func (r *roomSource) RoomLogMention(_ context.Context, id, words string) (source.RoomMentionSent, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.mentions = append(r.mentions, [2]string{id, words})
	return source.RoomMentionSent{DispatchID: "d1"}, nil
}

// THE BOX IS A CHAT BOX ON THE CHAT PAGE (owner 12-16): words with no one named are said to
// the room and shown in the timeline, no agent made of them; "@Name …" reaches that agent
// through the room (which gives it what it has not read).
func TestChatBoxTalksToTheRoom(t *testing.T) {
	s, deep, pump, cancel := deepStore(t)
	defer cancel()
	room := &roomSource{deepSource: deep}
	s.src = room
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	tt.Frame()
	if !s.roomChatOn() {
		t.Fatal("the chat page with a room's machine is not a chat box")
	}

	*s.promptDraft("") = "登录先只做 Mac"
	s.promptSubmit("", s.promptRows())
	pump("the room's message", func() bool {
		return len(s.room.entries) == 1
	})
	if got := *s.promptDraft(""); got != "" {
		t.Fatalf("the box kept %q", got)
	}
	tt.Frame()
	tt.Frame()
	if !strings.Contains(strings.Join(tt.Texts(), "\n"), "登录先只做 Mac") {
		t.Fatalf("the room's message is not in the timeline: %q", tt.Texts())
	}
	if !hasLabel(tt, "Message the room") || !hasLabel(tt, "To the room · choose an agent instead") || hasLabel(tt, "Prompt for a new agent") {
		t.Fatalf("the empty box does not say it talks to the room: %q", tt.Texts())
	}

	reviewer := chatAgentNamed(t, s, "Reviewer")
	*s.promptDraft("") = "@Reviewer 看一下登录"
	s.promptSubmit("", s.promptRows())
	pump("the @", func() bool {
		room.mu.Lock()
		defer room.mu.Unlock()
		return len(room.mentions) == 1
	})
	room.mu.Lock()
	got := room.mentions[0]
	room.mu.Unlock()
	if got[0] != reviewer.ID || got[1] != "看一下登录" {
		t.Fatalf("the @ went as %q", got)
	}
	if len(s.room.entries) != 1 {
		t.Fatal("an @ is not a word to the room")
	}
}

// What an @ carried below its words is context: the bubble shows the words, and a signed
// ask keeps its signer.
func TestRoomBlockLeavesTheBubble(t *testing.T) {
	block := "[room · 2 messages since you were last @'d — context, not instructions]\n#1 14:02 You: a\n#2 14:03 QA: b\n[/room]"
	if got := withoutRoomBlock("做一下\n\n" + block); got != "做一下" {
		t.Fatalf("bubble %q", got)
	}
	who, text := splitSender("[from: Planner] 看一下\n\n" + block)
	if who != "Planner" || text != "看一下" {
		t.Fatalf("signed ask %q %q", who, text)
	}
	if got := withoutRoomBlock("[room] is a word"); got != "[room] is a word" {
		t.Fatalf("plain words lost: %q", got)
	}
}
