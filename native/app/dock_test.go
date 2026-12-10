package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestDockTradesNavigationForPrompt(t *testing.T) {
	for _, viewport := range []struct {
		name    string
		width   int
		reduced bool
	}{
		{"desktop", 1180, false},
		{"phone", 390, false},
		{"reduced motion", 1180, true},
	} {
		t.Run(viewport.name, func(t *testing.T) {
			s := &Store{stop: StopAgents, Skin: "ink"}
			tt := ui.NewTester(s.View, viewport.width, 760)
			tt.SetPreferences(ui.Preferences{ReduceMotion: viewport.reduced, TextScale: 1})
			const field = "Prompt for a new agent"
			check := func(open bool) {
				t.Helper()
				for _, label := range []string{"Zoom out", "artifacts", "agents"} {
					if _, shown := tt.Find(label); shown == open {
						t.Errorf("prompt open = %v: navigation control %q present = %v", open, label, shown)
					}
				}
				if _, shown := tt.Find(field); shown != open {
					t.Errorf("prompt open = %v: input present = %v", open, shown)
				}
			}
			check(false)

			tt.Key(0, ui.KeyEnter)
			tt.Frame()
			check(true) // The departing navigation is already inert.
			tt.Advance(200 * time.Millisecond)
			if !tt.Focused(field) {
				t.Fatal("opening the dock did not focus its input")
			}
			tt.Type("keep my draft")
			tt.Key(0, ui.KeyEscape)
			tt.Frame()
			check(false)
			tt.Advance(200 * time.Millisecond)

			tt.Key(0, ui.KeyEnter)
			tt.Frame()
			check(true)
			if draft := *s.promptDraft(""); draft != "keep my draft" {
				t.Errorf("draft after reopening = %q", draft)
			}
		})
	}
}
