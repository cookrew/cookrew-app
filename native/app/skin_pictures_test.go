package app

import (
	"context"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The skins worn on the demo cast, for a look (parity/out/skin-*.png): the
// ground's texture under the tiles, and the picker over it.
func TestSkinPictures(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	for _, shot := range []struct {
		id    string
		dark  bool
		sheet bool
	}{{"shanshui", false, false}, {"aurora", true, false}, {"blueprint", true, false}, {"riso", false, false}, {"sakura", false, true}} {
		src := &skinSource{accountSource: &accountSource{fx: loadFixture(t)}, answer: "hold"}
		updates := make(chan func(), 64)
		s := &Store{stop: StopWorkspaces}
		s.Run(ctx, src, func(fn func()) { updates <- fn })
		tt := ui.NewTester(s.View, 1180, 760)
		tt.SetDark(shot.dark)
		for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Skin != shot.id {
			s.Skin = shot.id
			tt.Frame()
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatal("no fleet")
			}
		}
		s.skinSheet = shot.sheet
		// The texture is drawn off the UI thread: wait for it.
		deadline := time.Now().Add(10 * time.Second)
		for SkinGround(shot.id, InkOf(shot.id, shot.dark).Dark, 1180, 760-HeaderH, 1, 1180, nil) == nil && time.Now().Before(deadline) {
			time.Sleep(50 * time.Millisecond)
		}
		drain(updates)
		tt.Frame()
		writePNG(t, "../parity/out/skin-"+shot.id+".png", tt.Image())
	}
}

func drain(ch chan func()) {
	for {
		select {
		case fn := <-ch:
			fn()
		default:
			return
		}
	}
}
