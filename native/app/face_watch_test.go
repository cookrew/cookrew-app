package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// setPhase puts one of this machine's agents in a phase, as the feed would.
func setPhase(t *testing.T, s *Store, id, phase string) {
	t.Helper()
	snap := s.localMachine().Snapshot
	for wi := range snap.Workspaces {
		for ai := range snap.Workspaces[wi].Agents {
			if snap.Workspaces[wi].Agents[ai].ID == id {
				snap.Workspaces[wi].Agents[ai].Phase = phase
				return
			}
		}
	}
	t.Fatalf("no agent %s", id)
}

// An agent whose turn ended while a subagent still runs and a monitor still
// watches: its card says what it waits on (AgentCard.tsx · useAgentWord), not
// DONE; without the subagent it says it is monitoring; working, it says working.

// The face says it too (InkAvatar · Beads, Seal, Watch): a parked agent is the
// bare ink under its beads with the running count on its shoulder, and a teal
// arc while a monitor watches. Measured on the crew's face: teal pixels, and the
// seal's red, where the old face drew neither.

// countNear counts the pixels in r of the tester's image within a few levels of col.
func countNear(tt *ui.Tester, r ui.Rect, col ui.Color) int {
	img := tt.Image()
	want := col
	sc := float32(img.Bounds().Dx()) / 1180
	n := 0
	for y := int(r.Y * sc); y < int((r.Y+r.H)*sc); y++ {
		for x := int(r.X * sc); x < int((r.X+r.W)*sc); x++ {
			p := img.RGBAAt(x, y)
			if near(p.R, want.R) && near(p.G, want.G) && near(p.B, want.B) {
				n++
			}
		}
	}
	return n
}

func near(a, b uint8) bool {
	d := int(a) - int(b)
	return d > -14 && d < 14
}

// flakyWatches answers its lists only after refusing twice, as a daemon still starting does.
type flakyWatches struct {
	*deepSource
	asked atomic.Int32
}

func (f *flakyWatches) Subagents(ctx context.Context) (json.RawMessage, error) {
	if f.asked.Add(1) <= 2 {
		return nil, errors.New("not up yet")
	}
	return f.deepSource.Subagents(ctx)
}

// A list missed at launch is asked for again: the sweep says a card only when
// its list moves, so one missed answer used to leave every face bare for good.
func TestWatchesAskedAgainWhileTheDaemonStarts(t *testing.T) {
	was := watchRetry
	watchRetry = 10 * time.Millisecond
	defer func() { watchRetry = was }()
	src := &flakyWatches{deepSource: &deepSource{accountSource: &accountSource{fx: loadFixture(t)}}}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	for len(s.subsOf("rr-reviewer")) == 0 {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatalf("the subagents were never read again (asked %d times)", src.asked.Load())
		}
	}
	if !strings.Contains(s.subsOf("rr-reviewer")[0].Type, "Explore") {
		t.Errorf("read: %+v", s.subsOf("rr-reviewer"))
	}
}
