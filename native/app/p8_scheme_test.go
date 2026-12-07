package app

import (
	"context"
	"image/color"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// main.tsx · applyColorScheme: under a dark system the desktop's window stays on
// paper, a browser's page goes to night; a skin drawn only dark is night on both.
func TestSchemeFollowsThePage(t *testing.T) {
	for _, tc := range []struct {
		skin       string
		auto, dark bool
		night      bool
	}{
		{"ink", false, true, false}, {"ink", true, true, true}, {"ink", true, false, false},
		{"aurora", false, false, true}, {"riso", true, true, false}, {"nope", true, true, true},
		{"poi", false, true, false}, {"poi", true, true, true}, {"poi", true, false, false},
	} {
		if got := skinNight(tc.skin, tc.auto, tc.dark); got != tc.night {
			t.Errorf("skinNight(%q, auto %v, dark %v) = %v", tc.skin, tc.auto, tc.dark, got)
		}
	}
	paper := func(auto bool) color.Color {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
		defer cancel()
		updates := make(chan func(), 64)
		s := &Store{stop: StopWorkspaces, SchemeAuto: auto}
		s.Run(ctx, &accountSource{fx: loadFixture(t)}, func(fn func()) { updates <- fn })
		for s.localMachine() == nil || s.localMachine().Snapshot == nil {
			select {
			case fn := <-updates:
				fn()
			case <-ctx.Done():
				t.Fatal("no fleet")
			}
		}
		tt := ui.NewTesterWith(s.View, 1180, 760, ui.TesterOptions{Dark: true})
		tt.Frame()
		return tt.Image().At(590, 380)
	}
	near := func(c color.Color, want ui.Color) bool {
		r, g, b, _ := c.RGBA()
		d := func(x uint32, y uint8) int { return int(x>>8) - int(y) }
		return abs(d(r, want.R)) < 40 && abs(d(g, want.G)) < 40 && abs(d(b, want.B)) < 40
	}
	if c := paper(false); !near(c, InkOf("ink", false).Paper) {
		t.Errorf("the desktop under a dark system: %v, not the day's paper", c)
	}
	if c := paper(true); !near(c, InkOf("ink", true).Paper) {
		t.Errorf("a browser's page under a dark system: %v, not the night's paper", c)
	}
}
