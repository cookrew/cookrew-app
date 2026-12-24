package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Pinned at the foot of a record whose newest turn is taller than the view,
// with a few turns not read yet above it (the owner's 版本经理, 12-04): every
// frame the app drew for anything else used to flip the transcript between its
// foot and a place a few placeholders up. The placeholders' height was guessed
// again each frame from the turns PAINTED last frame — the newest alone at the
// foot, two turns a little higher — so the guess flipped with the view, every
// placeholder above flipped with it, and the foot was written back only on the
// frame after. TranscriptView.tsx guesses from every turn held, once per page.
func TestTranscriptFootHoldsStillWhilePinned(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	for i := 0; i < 6; i++ {
		tt.Frame()
	}
	m := s.chat
	// A few turns not read yet above the ones held, and no older page to ask for.
	var rows []StreamCheckpoint
	for _, r := range m.index {
		if r.Ordinal >= deepTurns-15 {
			rows = append(rows, r)
		}
	}
	m.index, m.atOldest, m.back = rows, true, ""
	for i := 0; i < 6; i++ {
		tt.Frame()
	}
	// The newest turn comes in, taller than the view.
	reply := strings.Repeat("A long paragraph of the newest answer that wraps over several lines in the bubble, and then some more words.\n\n", 10)
	tall := TraceBlock{ID: "t121", Ordinal: deepTurns + 1, Prompt: "One more", Reply: reply}
	m.takeTail(streamTail{Block: &tall, Final: true, Total: deepTurns + 1})
	for i := 0; i < 6; i++ {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	if !m.stuck {
		t.Fatalf("not pinned after the newest turn came in: Y %v of %v", m.scroll.Y, m.scroll.MaxY)
	}
	// Frames the app draws for anything else (the fleet, a face) leave it where it is.
	est, foot := m.est, m.scroll.MaxY
	for i := 0; i < 12; i++ {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
		if m.scroll.Y < m.scroll.MaxY-0.5 || m.scroll.MaxY != foot || m.est != est {
			t.Fatalf("frame %d: pinned but drawn at Y %v of %v (foot was %v), placeholders %v (were %v)",
				i, m.scroll.Y, m.scroll.MaxY, foot, m.est, est)
		}
	}
	if !tt.HasText("One more") {
		t.Fatalf("the foot does not show the newest turn: %q", tt.Texts())
	}
}

// See postmortem/2026-12-04-chat-cannot-be-scrolled-off-its-end.md.
//
// The reader scrolls up from the foot of a transcript as a touchpad does — a
// few DIPs a frame — and as a wheel's notch glides: the view goes up and stays
// there. The foot's pin used to take back every move that ended within 24 of the
// bottom, so small steps never got away from it.
func TestTranscriptScrollsUpFromTheFoot(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	for i := 0; i < 6; i++ {
		tt.Frame()
	}
	m := s.chat
	if !m.stuck || m.scroll.MaxY <= 0 {
		t.Fatalf("not at the foot of a long record: stuck %v, maxY %v", m.stuck, m.scroll.MaxY)
	}
	r := m.viewR
	x, y := r.X+r.W/2, r.Y+r.H/2
	foot := m.scroll.MaxY

	// A touchpad: 4 DIPs a frame, twenty frames.
	for i := 0; i < 20; i++ {
		tt.Scroll(x, y, 0, -4)
		tt.Frame()
	}
	tt.Frame()
	if m.stuck || m.scroll.Y > foot-60 {
		t.Fatalf("touchpad: Y %v of %v after 80 DIPs up (stuck %v)", m.scroll.Y, foot, m.stuck)
	}
	held := m.scroll.Y
	for i := 0; i < 10; i++ {
		tt.Frame()
	}
	if m.scroll.Y != held {
		t.Fatalf("touchpad: the view moved on its own, %v → %v", held, m.scroll.Y)
	}

	// Back to the foot: the pin takes it again.
	for i := 0; i < 40 && !m.stuck; i++ {
		tt.Scroll(x, y, 0, 40)
		tt.Frame()
	}
	tt.Frame()
	if !m.stuck {
		t.Fatalf("back at the foot, not pinned: Y %v of %v", m.scroll.Y, m.scroll.MaxY)
	}

	// Pinned, the record grows (a new turn comes in): the view follows the foot.
	grown := TraceBlock{ID: "t121", Ordinal: deepTurns + 1, Prompt: "One more", Reply: "Answer 121.\n\nWith a second paragraph."}
	m.takeTail(streamTail{Block: &grown, Final: true, Total: deepTurns + 1})
	for i := 0; i < 6; i++ {
		tt.Frame()
	}
	if !m.stuck || m.scroll.MaxY <= foot || m.scroll.Y < m.scroll.MaxY-0.5 || !tt.HasText("Answer 121.") {
		t.Fatalf("grown: Y %v of %v (was %v), stuck %v", m.scroll.Y, m.scroll.MaxY, foot, m.stuck)
	}

	// A wheel's notch glides up over a moment.
	foot = m.scroll.MaxY
	tt.Wheel(x, y, 0, -120)
	for i := 0; i < 30; i++ {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	if m.stuck || m.scroll.Y > foot-60 {
		t.Fatalf("wheel: Y %v of %v after a notch up (stuck %v)", m.scroll.Y, foot, m.stuck)
	}
}

// THE KEYBOARD IN FULL VIEW (owner 12-19 L357: 「手机键盘popout需要把对话对应顶起」): a reader above
// the transcript's foot keeps what stood at the foot there as the keyboard comes up on a phone.
func TestTranscriptKeyboardKeepsTheFoot(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 390, 844)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	for i := 0; i < 6; i++ {
		tt.Frame()
	}
	m := s.chat
	if m.scroll.MaxY < 400 {
		t.Skipf("the transcript is too short to scroll: %v", m.scroll.MaxY)
	}
	// The reader scrolls 200 up from the foot.
	m.scroll.Y = m.scroll.MaxY - 200
	m.stuck = false
	for i := 0; i < 4; i++ {
		tt.Frame()
	}
	fromFoot := func() float32 { return m.scroll.MaxY - m.scroll.Y }
	if d := fromFoot(); d < 195 || d > 205 {
		t.Fatalf("the reader stands %v from the foot, want 200", d)
	}
	before := m.anchorH
	tt.SetInsets(0, 0, 330, 0)
	for i := 0; i < 6; i++ {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	shot(t, tt, "full-keyboard.png")
	if m.anchorH >= before {
		t.Fatalf("the keyboard did not shorten the transcript: %v, was %v", m.anchorH, before)
	}
	if d := fromFoot(); d < 195 || d > 205 {
		t.Fatalf("the keyboard left the reader %v from the foot, want 200 (Y %v of %v)", d, m.scroll.Y, m.scroll.MaxY)
	}
}
