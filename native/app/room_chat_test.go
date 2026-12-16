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

type roomSent struct {
	ids   []string
	words string
}

// roomSource is the fixture's machine with a room's chat: what is said and who is @'d.
type roomSource struct {
	*deepSource
	mu       sync.Mutex
	entries  []source.RoomLogEntry
	mentions []roomSent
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

func (r *roomSource) RoomLogMention(_ context.Context, ids []string, words string) (source.RoomMentionSent, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.mentions = append(r.mentions, roomSent{append([]string(nil), ids...), words})
	var to []source.RoomLogPerson
	var sent []source.RoomGivenSent
	for _, id := range ids {
		to = append(to, source.RoomLogPerson{Name: id, TerminalID: id})
		sent = append(sent, source.RoomGivenSent{TerminalID: id, DispatchID: "d-" + id})
	}
	e := source.RoomLogEntry{ID: int64(len(r.entries) + 1), At: float64(time.Now().UnixMilli()), Kind: "mention", From: source.RoomLogPerson{Name: "You"}, To: to, Text: words}
	r.entries = append(r.entries, e)
	return source.RoomMentionSent{Entry: e, Sent: sent}, nil
}

func (r *roomSource) sentTimes() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.mentions)
}

// roomChatStore is the fixture's chat page with a room behind it.
func roomChatStore(t *testing.T) (*Store, *roomSource, *ui.Tester, func(string, func() bool), context.CancelFunc) {
	t.Helper()
	s, deep, pump, cancel := deepStore(t)
	room := &roomSource{deepSource: deep}
	s.src = room
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	tt.Frame()
	return s, room, tt, pump, cancel
}

// THE BOX IS A CHAT BOX ON THE CHAT PAGE (owner 12-16): words with no one named are said to
// the room and shown in the timeline, no agent made of them; "@Name …" reaches that agent
// through the room (which gives it what it has not read).
func TestChatBoxTalksToTheRoom(t *testing.T) {
	s, room, tt, pump, cancel := roomChatStore(t)
	defer cancel()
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
	pump("the @", func() bool { return room.sentTimes() == 1 })
	room.mu.Lock()
	got := room.mentions[0]
	room.mu.Unlock()
	if len(got.ids) != 1 || got.ids[0] != reviewer.ID || got.words != "@Reviewer 看一下登录" {
		t.Fatalf("the @ went as %+v", got)
	}
}

// THE BOX STAYS THE ROOM'S (owner 12-16, 按建议推进): Reply puts the agent's @ at the head of the
// words instead of taking the box; two @'s reach both agents in one message; over the box a line
// says who the words reach and how much unread room goes with each.
func TestRoomBoxNamesWhoItReaches(t *testing.T) {
	s, room, tt, pump, cancel := roomChatStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	checker := chatAgentNamed(t, s, "Checker")
	s.room = roomChat{ws: s.openWorkspace().ID, at: time.Now(), entries: []source.RoomLogEntry{
		{ID: 1, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "a"},
		{ID: 2, Kind: "mention", From: source.RoomLogPerson{Name: "You"}, To: []source.RoomLogPerson{{Name: "Checker", TerminalID: checker.ID}}, Text: "@Checker b"},
		{ID: 3, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "c"},
	}}
	room.mu.Lock()
	room.entries = append([]source.RoomLogEntry(nil), s.room.entries...)
	room.mu.Unlock()

	s.chatPick(reviewer, true)
	if to, _ := s.promptTo(); to != "" {
		t.Fatalf("Reply took the box for %q", to)
	}
	if got := *s.promptDraft(""); got != "@Reviewer " {
		t.Fatalf("Reply wrote %q", got)
	}
	s.chatPick(checker, true)
	if got := *s.promptDraft(""); got != "@Checker @Reviewer " {
		t.Fatalf("a second Reply wrote %q", got)
	}
	*s.promptDraft("") += "看一下"
	if got := s.roomPreview(*s.promptDraft(""), s.promptRows()); got != "→ Checker +1 · Reviewer +3 unread" {
		t.Fatalf("preview %q", got)
	}
	if got := s.roomPreview("登录先只做 Mac", s.promptRows()); got != "→ the room · everyone sees it, no agent starts" {
		t.Fatalf("preview to the room %q", got)
	}
	s.pr.bufSet = false
	tt.Frame()
	s.promptSubmit("", s.promptRows())
	pump("the @ to both", func() bool { return room.sentTimes() == 1 })
	room.mu.Lock()
	got := room.mentions[0]
	room.mu.Unlock()
	if len(got.ids) != 2 || got.ids[0] != checker.ID || got.ids[1] != reviewer.ID {
		t.Fatalf("the @ went to %v", got.ids)
	}
}

// An agent waiting on a question is answered, not queued behind its own question.
func TestRoomAtAWaitingAgentAnswersIt(t *testing.T) {
	s, room, _, _, cancel := roomChatStore(t)
	defer cancel()
	planner := chatAgentNamed(t, s, "Planner")
	if s.liveMenu(planner.ID) == nil {
		t.Skip("the fixture's Planner holds no menu")
	}
	*s.promptDraft("") = "@Planner 用第二个"
	s.promptSubmit("", s.promptRows())
	if room.sentTimes() != 0 {
		t.Fatal("words to a waiting agent were queued behind its question")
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
