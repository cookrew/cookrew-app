package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner 12-19: on a phone the close sheet ran off both edges (a fixed 680 wide),
// and the box's tray of chips stood over the feed's last bubble.
func TestPhoneSheetAndTrayFit(t *testing.T) {
	const pw, ph = 390, 844
	s, _, _ := chatFullWorld(t, pw)
	tt := ui.NewTester(s.View, pw, ph)
	tt.SetPreferences(ui.Preferences{TextScale: 1})
	settle := func() {
		for i := 0; i < 30; i++ {
			tt.Frame()
			tt.Advance(16 * time.Millisecond)
		}
	}
	settle()

	// The feed ends over the tray while the tray is up.
	before := s.chatViewH
	s.openPrompt()
	settle()
	if !s.pr.trayUp {
		t.Skip("the tray is not up on the chat page")
	}
	if rise := before - s.chatViewH; rise < promptTrayRise-6-1 {
		t.Errorf("the feed kept its foot under the tray: it rose %.1f, want %d", rise, promptTrayRise-6)
	}
	s.pr.open, s.pr.focus = false, false

	// The close sheet fits the phone, its buttons in reach.
	a := s.openWorkspace().Agents[0]
	s.closing = a.ID
	settle()
	for _, label := range []string{"Retire this agent?", "Cancel", "Retire agent"} {
		r, ok := tt.Find(label)
		if !ok {
			t.Fatalf("no %q on the close sheet: %q", label, tt.Texts())
		}
		if r.X < 0 || r.X+r.W > pw {
			t.Errorf("%q runs off a %d-wide phone: %+v", label, pw, r)
		}
	}
}
