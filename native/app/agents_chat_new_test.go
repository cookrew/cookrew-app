package app

import (
	"testing"
	"time"
)

// While the reader is at the foot, new messages follow. When they have scrolled away to read
// older messages, a new arrival leaves the scroll where it is and offers a jump pill; a press
// glides back to the foot and hides the pill.
func TestChatNewMessagePillWhenReadingOlder(t *testing.T) {
	s, tt, x, y, cancel := chatBounceStore(t, 420)
	defer cancel()
	sc := &s.chatScroll
	if sc.MaxY < 100 || sc.Y < sc.MaxY-0.5 {
		t.Fatalf("the feed should start at its foot with room to scroll: Y %v MaxY %v", sc.Y, sc.MaxY)
	}
	if tt.HasText("new message") || tt.HasText("new messages") {
		t.Fatalf("a new-message pill is showing before anything arrived: %q", tt.Texts())
	}

	tt.Scroll(x, y, 0, -80)
	settle(tt)
	if sc.Y >= sc.MaxY-32 {
		t.Fatalf("the test did not scroll away from the foot: Y %v MaxY %v", sc.Y, sc.MaxY)
	}
	above := sc.Y

	// An agent starts work (Notes, at rest, comes into the feed at its end) while the reader is above.
	ws := s.openWorkspace()
	var target *FleetAgent
	for i := range ws.Agents {
		if ws.Agents[i].Name == "Notes" {
			target = &ws.Agents[i]
		}
	}
	if target == nil {
		t.Fatal("no Notes in the fixture")
	}
	at := float64(time.Now().UnixMilli() + 5000)
	target.Phase, target.PhaseSince = "thinking", &at
	settle(tt)
	if len(s.chatNewIds) == 0 {
		t.Fatal("the new message was not noticed while reading older messages")
	}
	if sc.Y != above {
		t.Fatalf("the feed moved while the reader read older messages: %v -> %v", above, sc.Y)
	}
	if !tt.HasText("↓") || !tt.HasText("1 new message") {
		t.Fatalf("no new-message jump pill: %q", tt.Texts())
	}
	shot(t, tt, "chat-new-message-pill.png")

	must(t, tt.Click("1 new message. Jump to latest"))
	for i := 0; i < 120 && (sc.Y < sc.MaxY-0.5 || sc.Scrolling()); i++ {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	if sc.Y < sc.MaxY-0.5 {
		t.Fatalf("the pill did not bring the feed to its foot: Y %v MaxY %v", sc.Y, sc.MaxY)
	}
	if len(s.chatNewIds) != 0 || tt.HasText("1 new message") {
		t.Fatalf("the pill stayed after jumping to the foot: %q", tt.Texts())
	}

	// At the foot again, the next arrival follows without a pill.
	if tt.HasText("new message") {
		t.Fatalf("pill at the foot: %q", tt.Texts())
	}
	at2 := at + 1000
	target.Phase, target.PhaseSince = "thinking", &at2
	settle(tt)
	if len(s.chatNewIds) != 0 {
		t.Fatalf("the new arrival at the foot was held back: %v", s.chatNewIds)
	}
}
