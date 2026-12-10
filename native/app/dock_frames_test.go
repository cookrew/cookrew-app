package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// TestDockSwapFrames writes the bar-to-box handoff on the fixture crew, frame by
// frame, for a person to look at: COOKREW_DOCK_FRAMES=<dir> go test ./app -run DockSwapFrames.
func TestDockSwapFrames(t *testing.T) {
	dir := os.Getenv("COOKREW_DOCK_FRAMES")
	if dir == "" {
		t.Skip("set COOKREW_DOCK_FRAMES to a folder to write the frames")
	}
	fx := loadFixture(t)
	src := &accountSource{fx: fx}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	if raw, err := src.Workspace(ctx); err == nil {
		s.applyWorkspace(raw)
	}
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{TextScale: 1})
	settle := func() {
		for i := 0; i < 20; i++ {
			for len(updates) > 0 {
				(<-updates)()
			}
			tt.Frame()
			time.Sleep(10 * time.Millisecond)
		}
		tt.Advance(time.Second)
	}
	settle()
	shot := func(name string) {
		writePNG(t, filepath.Join(dir, name+".png"), tt.Image())
	}
	shot("0-bar")
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	for _, ms := range []int{0, 45, 90, 135, 200} {
		if ms > 0 {
			tt.Advance(45 * time.Millisecond)
		}
		shot(fmt.Sprintf("1-open-%03dms", ms))
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	for _, ms := range []int{0, 45, 90, 135, 200} {
		if ms > 0 {
			tt.Advance(45 * time.Millisecond)
		}
		shot(fmt.Sprintf("2-fold-%03dms", ms))
	}
}
