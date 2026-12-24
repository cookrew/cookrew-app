package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// @/# ANYWHERE (owner 12-18 L322: 「@# 要求可以在 inputbox 任意位置唤起」): the "@…" or "#…" is
// read up to the caret, so one typed mid-sentence opens the picker, and taking a name leaves the
// words after the caret where they were.
func TestAtOpensWhereTheCaretIs(t *testing.T) {
	s, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	typeIn(tt, s, "fix this please")
	// The caret back to just after "fix ".
	for range len("this please") {
		tt.Key(0, ui.KeyLeft)
	}
	tt.Frame()
	typeIn(tt, s, "@rev")
	if !hasLabel(tt, "Send to") {
		t.Fatalf("no picker for an @ mid-sentence: words %q caret %d", s.pr.shown, s.pr.caret)
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	tt.Frame()
	if s.pr.shown != "fix @Reviewer this please" {
		t.Fatalf("taking Reviewer mid-sentence gave %q", s.pr.shown)
	}
}

func TestWordsToTheCaret(t *testing.T) {
	if got := wordsTo("ask @re about it", 7); got != "ask @re" {
		t.Fatalf("wordsTo: %q", got)
	}
	if got := wordsTo("中文 @手机", 5); got != "中文 @手" {
		t.Fatalf("wordsTo counts runes: %q", got)
	}
	if got := wordsTo("abc", 99); got != "abc" {
		t.Fatalf("wordsTo past the end: %q", got)
	}
	p := promptBox{shown: "ask @re about it", caret: 7, caretFor: "ask @re about it"}
	if got := p.toCaret(); got != "ask @re" {
		t.Fatalf("toCaret: %q", got)
	}
	p.shown = "ask @re about it!" // typed since the field was built: read to the end
	if got := p.toCaret(); got != p.shown {
		t.Fatalf("toCaret on new words: %q", got)
	}
	if takenName("@Bob", "hi @b there", 5) != "@Bob" || takenName("@Bob", "hi @b", 5) != "@Bob " || takenName("@Bob", "hi @bx", 5) != "@Bob " {
		t.Fatal("takenName's space")
	}
}

// WORDS WRAP (owner 12-18 L322: 「inputbox文本框中自动换行」): long words run to lines and the box
// grows up with them, its foot kept; Enter still sends, emptied it drops back to one line.
func TestLongWordsGrowTheBox(t *testing.T) {
	s, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	typeIn(tt, s, "short")
	tt.Frame()
	if s.pr.grow != 0 {
		t.Fatalf("one line grew the box by %g", s.pr.grow)
	}
	typeIn(tt, s, " "+strings.Repeat("a long sentence that keeps going ", 12))
	tt.Frame()
	tt.Frame()
	if s.pr.grow <= 0 {
		t.Fatalf("long words did not grow the box: %q", s.pr.shown)
	}
	shot(t, tt, "prompt-wrapped.png")
	tt.Key(ui.Shift, ui.KeyEnter)
	tt.Frame()
	if !strings.Contains(s.pr.shown, "\n") {
		t.Fatalf("Shift+Enter broke no line: %q", s.pr.shown)
	}
}

// THE KEYBOARD (owner 12-18 L322: 「手机输入时键盘出现，正文跟着走」): on a phone, the keyboard
// coming up keeps a reader at the feed's end at its end, in every look, and the box's lines with it.
func TestPhoneKeyboardKeepsTheFeedEnd(t *testing.T) {
	s, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	tt.SetSize(390, 844)
	for range 4 {
		tt.Frame()
	}
	s.chatScroll.Y = 1 << 20 // at the foot
	tt.Frame()
	tt.Frame()
	shot(t, tt, "phone-before-keyboard.png")
	tt.SetInsets(0, 0, 320, 0)
	typeIn(tt, s, strings.Repeat("words for the agents ", 6))
	tt.Frame()
	tt.Frame()
	if s.pr.grow <= 0 {
		t.Fatalf("long words on a phone did not grow the box: %q", s.pr.shown)
	}
	if s.chatScroll.Y < s.chatScroll.MaxY-1 {
		t.Fatalf("the keyboard left the feed at %g of %g", s.chatScroll.Y, s.chatScroll.MaxY)
	}
	shot(t, tt, "phone-keyboard.png")
}

// See postmortem/2026-12-04-chat-cannot-be-scrolled-off-its-end.md.
//
// THE KEYBOARD, OFF THE END (owner 12-19 L357: 「手机键盘popout需要把对话对应顶起」): a reader a little
// above the feed's end keeps what stood at its foot there as the keyboard and the tray come up;
// the turns move up by what they took.
func TestPhoneKeyboardLiftsTheFeedOffTheEnd(t *testing.T) {
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt.SetSize(390, 844)
	atRest(t, s, tt)
	s.chatScroll.Y = 1 << 20
	settle(tt)
	s.chatScroll.Y -= 120
	settle(tt)
	fromEnd := func() float32 { return s.chatScroll.MaxY - s.chatScroll.Y }
	if d := fromEnd(); d < 119 || d > 121 {
		t.Fatalf("the reader stands %g from the end, want 120", d)
	}
	s.openPrompt()
	tt.SetInsets(0, 0, 330, 0)
	settle(tt)
	if d := fromEnd(); d < 119 || d > 121 {
		t.Fatalf("the keyboard left the reader %g from the end, want 120 (Y %g of %g)", d, s.chatScroll.Y, s.chatScroll.MaxY)
	}
	shot(t, tt, "phone-keyboard-off-end.png")
}

func TestKeepFootY(t *testing.T) {
	if y := keepFootY(60, 565, 281); y != 344 {
		t.Fatalf("shrunk by 284: %g", y)
	}
	if y := keepFootY(100, 281, 565); y != 0 {
		t.Fatalf("grown past the top: %g", y)
	}
}

// The box grows in the frame the words run to lines, with no further key (0.8.224 package: it
// stood a line behind the words, and the last lines ran out of it until the next key).
func TestBoxCatchesUpWithoutAnotherKey(t *testing.T) {
	_, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	tt.Type(strings.Repeat("a long sentence that keeps going ", 12))
	tt.Frame()
	field, ok1 := tt.Find("Message the agents")
	send, ok2 := tt.Find("Send")
	if !ok1 || !ok2 || field.H <= promptLineH {
		t.Fatalf("field %v (%v), send %v (%v)", field, ok1, send, ok2)
	}
	// A grown box keeps Send on the words' last line; one a line behind leaves the field running
	// out under it.
	if over := field.Y + field.H - (send.Y + send.H); over > 12 {
		t.Fatalf("after one frame the words run %g under Send: field %v send %v", over, field, send)
	}
}

// Words that come in whole (a drop, a dictation, the drive line) grow the box with no key after
// them: the field's new height is only known after the frame that lays it out.
func TestBoxGrowsForWordsSetWhole(t *testing.T) {
	s, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	to, _ := s.promptTo()
	*s.promptDraft(to) = strings.Repeat("a long sentence that keeps going ", 12)
	tt.Frame()
	field, ok1 := tt.Find("Message the agents")
	send, ok2 := tt.Find("Send")
	if !ok1 || !ok2 || field.H <= promptLineH {
		t.Fatalf("field %v (%v), send %v (%v)", field, ok1, send, ok2)
	}
	if over := field.Y + field.H - (send.Y + send.H); over > 12 {
		t.Fatalf("words set whole run %g under Send: field %v send %v", over, field, send)
	}
}
