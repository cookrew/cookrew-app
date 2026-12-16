package app

import (
	"context"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// roomPromptSource is the room's fixture that also answers menus, as the desktop's does.
type roomPromptSource struct {
	*roomSource
	amu     sync.Mutex
	answers []source.MenuAnswer
}

func (r *roomPromptSource) ListPresets(context.Context) ([]source.Preset, error) { return nil, nil }
func (r *roomPromptSource) AnswerMenu(_ context.Context, _ string, a source.MenuAnswer) (source.MenuResult, error) {
	r.amu.Lock()
	defer r.amu.Unlock()
	r.answers = append(r.answers, a)
	return source.MenuResult{OK: true}, nil
}
func (r *roomPromptSource) SpeakAvailable(context.Context) (bool, error) { return false, nil }
func (r *roomPromptSource) SpeakAudio(context.Context, string, string, string) ([]byte, string, error) {
	return nil, "", nil
}
func (r *roomPromptSource) SpeakCancel(string) {}
func (r *roomPromptSource) SaveAttachment(_ context.Context, name string, _ []byte) (string, error) {
	return "/tmp/" + name, nil
}
func (r *roomPromptSource) answered() int {
	r.amu.Lock()
	defer r.amu.Unlock()
	return len(r.answers)
}

// Owner 12-16 (L250, measured): the question an agent waits on stands under its message in the
// group chat and one tap answers it, on a desk and on a phone; "N NEED YOU" is a button.
func TestRoomQuestionAnsweredInTheChat(t *testing.T) {
	for _, w := range []int{1180, 390} {
		t.Run(itoa(w), func(t *testing.T) {
			s, room, _, pump, cancel := roomChatStore(t)
			defer cancel()
			src := &roomPromptSource{roomSource: room}
			s.src = src
			tt := ui.NewTester(s.View, w, 844)
			tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
			tt.Frame()
			planner := chatAgentNamed(t, s, "Planner")
			if s.waitViewOf(planner.ID) == nil {
				t.Skip("the fixture's Planner waits on nothing")
			}
			q := s.waitViewOf(planner.ID).choice.Question
			tt.Frame()
			if !strings.Contains(strings.Join(tt.Texts(), "\n"), q) {
				t.Fatalf("the question %q is not in the chat: %q", q, tt.Texts())
			}
			if r, ok := tt.Find("Show who needs you"); !ok || r.H < 18 {
				t.Fatalf(`"N NEED YOU" is not a button of a fair size: %+v`, r)
			}
			if err := tt.Click("Show who needs you"); err != nil {
				t.Fatal(`"N NEED YOU" is not a button`)
			}
			for i := 0; i < 6; i++ {
				tt.Frame()
			}
			label := rowLabel(s.waitViewOf(planner.ID).choice, 0)
			if err := tt.Click(label); err != nil {
				t.Fatalf("no option row %q in the chat: %v", label, err)
			}
			pump("the answer", func() bool { tt.Frame(); return src.answered() == 1 })
			if s.full != "" {
				t.Fatalf("answering a plain option left the chat for %q", s.full)
			}
		})
	}
}

// A working agent's message carries Stop: the Esc its terminal takes.
func TestRoomStopAWorkingAgent(t *testing.T) {
	s, room, tt, pump, cancel := roomChatStore(t)
	defer cancel()
	tt.Frame()
	var working *FleetAgent
	for _, a := range s.openWorkspace().Agents {
		if a.Phase == "thinking" {
			a := a
			working = &a
			break
		}
	}
	if working == nil {
		t.Skip("no agent at work in the fixture")
	}
	if err := tt.Click("Stop"); err != nil {
		t.Fatalf("no Stop on %s's message: %v", working.Name, err)
	}
	pump("the Esc", func() bool {
		tt.Frame()
		room.deepSource.accountSource.mu.Lock()
		defer room.deepSource.accountSource.mu.Unlock()
		for _, k := range room.deepSource.accountSource.typed {
			if k == working.ID+":\x1b" {
				return true
			}
		}
		return false
	})
}

// "@Planner ok" to an agent whose question takes no words brings the question into sight, no dead end.
func TestRoomAtAQuestionWithoutWordsShowsIt(t *testing.T) {
	s, _, tt, _, cancel := roomChatStore(t)
	defer cancel()
	planner := chatAgentNamed(t, s, "Planner")
	if v := s.waitViewOf(planner.ID); v == nil || hasWordsRow(v.choice) {
		t.Skip("the fixture's Planner question takes words")
	}
	*s.promptDraft("") = "@Planner ok"
	s.promptSubmit("", s.promptRows())
	tt.Frame()
	if s.slips.jump != planner.ID && s.slips.flash != planner.ID {
		t.Fatal("the question was not brought into sight")
	}
	if !strings.Contains(s.pr.err, "tap an option") {
		t.Fatalf("the error is %q", s.pr.err)
	}
}

// Owner 12-16 (L250, measured: a quarter of the @'s never got there and nothing said so): an @
// stands as the person's bubble until its agent takes it; one that never got there says why and
// offers Retry; once the agent's turn has it, the bubble steps aside.
func TestRoomAtSaysHowItFares(t *testing.T) {
	s, room, tt, pump, cancel := roomChatStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	setDelivery := func(state, err string) {
		room.mu.Lock()
		for i := range room.entries {
			if room.entries[i].Kind == "mention" {
				room.entries[i].Delivery = []source.RoomDelivery{{TerminalID: reviewer.ID, State: state, Error: err}}
			}
		}
		room.mu.Unlock()
		s.roomRefresh(s.openWorkspace().ID, true)
		pump("the room read", func() bool { tt.Frame(); return !s.room.busy })
		tt.Frame()
	}
	texts := func() string { return strings.Join(tt.Texts(), "\n") }

	*s.promptDraft("") = "@Reviewer look at login"
	s.promptSubmit("", s.promptRows())
	pump("the @", func() bool { tt.Frame(); return len(s.roomPending(s.openWorkspace().ID)) == 1 })
	tt.Frame()
	if !strings.Contains(texts(), "Delivered to") && !strings.Contains(texts(), "Queued") && !strings.Contains(texts(), "Sending to") {
		t.Fatalf("the @ shows no delivery: %q", tt.Texts())
	}
	if strings.Contains(texts(), "Sent to Reviewer") {
		t.Fatal("the toast still says Sent ahead of the delivery")
	}

	setDelivery("interrupted", "app quit")
	if !strings.Contains(texts(), "the app quit before it got there") {
		t.Fatalf("a failed @ does not say why: %q", tt.Texts())
	}
	if err := tt.Click("Retry"); err != nil {
		t.Fatal(err)
	}
	pump("the retry", func() bool { tt.Frame(); return room.sentTimes() == 2 })
	room.mu.Lock()
	again := room.mentions[1]
	room.mu.Unlock()
	if len(again.ids) != 1 || again.ids[0] != reviewer.ID || !strings.Contains(again.words, "look at login") {
		t.Fatalf("Retry sent %+v", again)
	}

	setDelivery("running", "")
	if strings.Contains(texts(), "Not delivered") || strings.Contains(texts(), "Delivered to") {
		t.Fatalf("a taken @ still stands as a bubble: %q", tt.Texts())
	}
}

// Reply sends to that agent alone: the @ at the draft's head is replaced, an @ inside the words stays.
func TestRoomReplyReplacesWhoTheDraftNamed(t *testing.T) {
	s, _, _, _, cancel := roomChatStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	for _, c := range []struct{ draft, want string }{
		{"@Checker look at the login", "@Reviewer look at the login"},
		{"@Checker @Planner both of you", "@Reviewer both of you"},
		{"fix what @Checker found", "@Reviewer fix what @Checker found"},
		{"@Reviewer again", "@Reviewer again"},
		{"", "@Reviewer "},
	} {
		*s.promptDraft("") = c.draft
		s.chatPick(reviewer, true)
		if got := *s.promptDraft(""); got != c.want {
			t.Errorf("Reply on %q: %q, want %q", c.draft, got, c.want)
		}
	}
}
