package app

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// TestThemeQA evaluates the real native view with synthetic fixture data.
// Set THEME_QA_SKIN to poi or glass and THEME_QA_CAPTURES to a capture directory.
func TestThemeQA(t *testing.T) {
	dir := os.Getenv("THEME_QA_CAPTURES")
	if dir == "" {
		t.Skip("set THEME_QA_CAPTURES to collect scene evidence")
	}
	skin := os.Getenv("THEME_QA_SKIN")
	if skin != "poi" && skin != "glass" {
		t.Fatal("THEME_QA_SKIN must be poi or glass")
	}
	modes := []struct {
		name     string
		dark     bool
		vibrancy bool
	}{{"day", false, false}, {"night", true, false}}
	if skin == "glass" {
		modes[0].name = "opaque"
		modes[0].dark = true
		modes[1].name = "material"
		modes[1].vibrancy = true
	}

	for _, mode := range modes {
		t.Run(mode.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			updates := make(chan func(), 64)
			// The desktop draws a both-ways skin by day; only an auto page (the console)
			// follows the system dark (p8_scheme.go · skinNight). Night needs SchemeAuto.
			s := &Store{stop: StopWorkspaces, SchemeAuto: mode.dark}
			s.Run(ctx, &skinSource{accountSource: &accountSource{fx: loadFixture(t)}, answer: "hold"}, func(fn func()) {
				select {
				case updates <- fn:
				case <-ctx.Done():
				}
			})
			tt := ui.NewTester(s.View, 1180, 760)
			tt.SetDark(mode.dark)
			tt.SetVibrancy(mode.vibrancy)
			for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
				select {
				case fn := <-updates:
					fn()
				case <-ctx.Done():
					t.Fatal("no fixture workspace")
				}
			}
			s.Skin = skin
			capture := func(scene, label string) {
				t.Helper()
				drain(updates)
				s.Skin = skin
				tt.Frame()
				if label != "" && !tt.HasText(label) {
					t.Fatalf("%s: missing %q", scene, label)
				}
				writePNG(t, filepath.Join(dir, skin+"-"+mode.name+"-"+scene+".png"), tt.Image())
			}
			capture("workspaces", "Release Room")
			s.goStop(StopAgents)
			capture("agents", "Reviewer")
			s.moreOpen = true
			capture("more", "REFRESH")
			s.moreOpen = false
			s.skinSheet = true
			capture("picker", "Glass")
			s.skinSheet = false
			s.closing = "rr-reviewer"
			s.closeErr = "The agent could not be closed."
			capture("confirmation-error", s.closeErr)
			s.closing, s.closeErr = "", ""
			s.openFull("rr-reviewer")
			capture("agent-full", "Reviewer")
		})
	}
}
