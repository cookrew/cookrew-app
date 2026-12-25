package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// chatBounceStore is the chat preview drawn at h, and a point over its feed.
func chatBounceStore(t *testing.T, h int) (*Store, *ui.Tester, float32, float32, func()) {
	t.Helper()
	s, _, cancel := slipsStore(t)
	s.shell.chatTour = "done"
	// The feed first shows at this height (the fixture drew it at another): it starts at its foot.
	s.chatTail = ""
	tt := ui.NewTester(s.View, 1180, h)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	settle(tt)
	x, y := float32(700), float32(160)
	tt.Move(x, y)
	return s, tt, x, y, cancel
}

// Owner 12-10: the talk exactly fills the feed, nothing scrolls, and scrolling still moves it a little and lets go.
func TestChatFeedBouncesWhenItFits(t *testing.T) {
	// Tall enough for the fixture's talk with its pages as cards (artifact_entry.go) and its question (chat_question.go).
	s, tt, x, y, cancel := chatBounceStore(t, 1140)
	defer cancel()
	if s.chatScroll.MaxY >= 0.5 {
		t.Fatalf("the feed should fit at this height: MaxY %v", s.chatScroll.MaxY)
	}
	for _, step := range []struct {
		dy    float32
		wheel bool
	}{{60, false}, {-60, false}, {3, true}, {-3, true}} {
		if step.wheel {
			tt.Wheel(x, y, 0, step.dy)
		} else {
			tt.Scroll(x, y, 0, step.dy)
		}
		settle(tt)
		// Scrolling down pulls the messages up, scrolling up pulls them down.
		if got := s.chatBounce.shown; step.dy > 0 && got > -5 || step.dy < 0 && got < 5 {
			t.Fatalf("scroll %v (wheel %v): the messages moved %v", step.dy, step.wheel, got)
		}
		tt.Advance(chatBounceRest + 20*time.Millisecond)
		settle(tt)
		if s.chatBounce.shown != 0 || s.chatBounce.raw != 0 {
			t.Fatalf("scroll %v: did not spring back: %v", step.dy, s.chatBounce.shown)
		}
	}
}

// Where the talk is taller than the feed it scrolls as before, and bounces only past its ends.
func TestChatFeedScrollsThenBouncesAtTheFoot(t *testing.T) {
	s, tt, x, y, cancel := chatBounceStore(t, 420)
	defer cancel()
	sc := &s.chatScroll
	if sc.MaxY < 50 || sc.Y < sc.MaxY-0.5 {
		t.Fatalf("the feed should start at its foot with room to scroll: Y %v MaxY %v", sc.Y, sc.MaxY)
	}
	tt.Scroll(x, y, 0, 40)
	settle(tt)
	if s.chatBounce.shown >= 0 || sc.Y < sc.MaxY-0.5 {
		t.Fatalf("past the foot: moved %v, Y %v of %v", s.chatBounce.shown, sc.Y, sc.MaxY)
	}
	tt.Advance(chatBounceRest + 20*time.Millisecond)
	settle(tt)
	foot := sc.Y
	tt.Scroll(x, y, 0, -40)
	settle(tt)
	if s.chatBounce.shown != 0 || sc.Y > foot-39 {
		t.Fatalf("scrolling up should scroll, not bounce: moved %v, Y %v (was %v)", s.chatBounce.shown, sc.Y, foot)
	}
}

// A fling that hits the end bounces once; the rest of its momentum does not hold the messages out.
func TestChatFeedFlingBouncesOnce(t *testing.T) {
	s, tt, x, y, cancel := chatBounceStore(t, 760)
	defer cancel()
	b := &s.chatBounce
	if !s.chatBounceTake(ui.InputEvent{Kind: ui.InputScroll, DY: 80, Precise: true, Momentum: true}) || b.raw <= 0 {
		t.Fatalf("a fling at the end should pull: raw %v", b.raw)
	}
	settle(tt)
	tt.Advance(chatBounceRest + 20*time.Millisecond)
	settle(tt)
	if !s.chatBounceTake(ui.InputEvent{Kind: ui.InputScroll, DY: 30, Precise: true, Momentum: true}) || b.raw != 0 {
		t.Fatalf("the fling's tail pulled again: raw %v", b.raw)
	}
	tt.Scroll(x, y, 0, 20) // fingers again: a new pull
	settle(tt)
	if b.raw <= 0 {
		t.Fatalf("a new scroll after the fling should pull: raw %v", b.raw)
	}
}

// A touchpad's small steps up leave the feed's foot, though blocks grow as it reads: following the
// end is for a reader who stands on it (postmortem/2026-12-04-chat-cannot-be-scrolled-off-its-end.md).
func TestChatFeedSmallStepsLeaveTheFoot(t *testing.T) {
	s, tt, x, y, cancel := chatBounceStore(t, 420)
	defer cancel()
	sc := &s.chatScroll
	foot := sc.Y
	for i := range 30 {
		if i == 10 {
			a := chatAgentNamed(t, s, "Reviewer")
			act := s.Activity[a.ID]
			act.TerminalID, act.Phase, act.WaitChoice = a.ID, "waiting", json.RawMessage(askedMenu)
			s.putActivity(act)
		}
		tt.Scroll(x, y, 0, -3)
		tt.Frame()
	}
	settle(tt)
	if sc.Y > foot-80 {
		t.Fatalf("30 steps of 3 up from the foot: Y %v, was %v, the end is %v", sc.Y, foot, sc.MaxY)
	}
}
