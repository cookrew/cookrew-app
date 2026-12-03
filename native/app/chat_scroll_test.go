package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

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
