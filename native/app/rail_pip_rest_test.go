package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A picture at rest asks for no frame. Before: every frame with a picture up asked for
// the next, so one command on a card kept the whole page building for 30 s — and a crew
// that never stops writing kept it building for good.
func TestAPictureAtRestBuildsNoFrames(t *testing.T) {
	s := railPipStore(t)
	builds := 0
	var tt *ui.Tester
	tt = ui.NewTester(func(c *ui.Context) { builds++; s.View(c) }, 1180, 760)
	tt.Frame()
	railPipAct(s, "quinn", "b1", tt.Now())
	tt.Frame()
	// It rises: a frame each refresh.
	was := builds
	tt.Advance(railPipRise / 2)
	if builds-was < 5 {
		t.Fatalf("%d frames while the picture rose, want one each refresh", builds-was)
	}
	tt.Advance(railPipRise)
	if it := s.railPip.find("b1"); it == nil || it.phase != railPipLive {
		t.Fatalf("the picture is not up after its rise: %+v", it)
	}
	// At rest: only the frames of its own deadlines (the dwell's end), not one each refresh.
	was = builds
	tt.Advance(railPipQuiet - 2*time.Second)
	if n := builds - was; n > 4 {
		t.Fatalf("the page was built %d times for a picture at rest, want its deadlines only", n)
	}
	if it := s.railPip.find("b1"); it == nil || it.phase != railPipLive {
		t.Fatalf("the picture left inside its quiet window: %+v", it)
	}
	// The quiet window ends with nothing else asking for a frame: it leaves, flies, and is gone.
	tt.Advance(3 * time.Second)
	if n := len(s.railPip.items); n != 0 {
		t.Fatalf("%d pictures still up after the quiet window and the flight", n)
	}
	was = builds
	tt.Advance(5 * time.Second)
	if n := builds - was; n > 1 {
		t.Fatalf("the page was built %d times with no picture up", n)
	}
}
