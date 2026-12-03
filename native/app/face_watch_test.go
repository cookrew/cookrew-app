package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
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
func TestCardSaysWhatItWaitsOn(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.card = "rr-reviewer"
	setPhase(t, s, "rr-reviewer", "replied")
	tt.Frame()
	if !tt.HasText("WAITING FOR 1 SUBAGENT · 1 MONITOR") {
		t.Fatalf("parked card: %q", tt.Texts())
	}
	if tt.HasText("DONE") {
		t.Errorf("a parked agent's card still says DONE: %q", tt.Texts())
	}
	// Its subagent returned: only the monitor is left.
	s.applyWatch(source.Change{Kind: source.SubagentsChanged, Payload: json.RawMessage(`{"terminalId":"rr-reviewer","subagents":[]}`)})
	tt.Frame()
	if !tt.HasText("MONITORING · 1") {
		t.Fatalf("watching card: %q", tt.Texts())
	}
	// A person, or work, comes first.
	setPhase(t, s, "rr-reviewer", "thinking")
	tt.Frame()
	if tt.HasText("MONITORING · 1") || !tt.HasText("WORKING") {
		t.Errorf("working card: %q", tt.Texts())
	}
}

// The face says it too (InkAvatar · Beads, Seal, Watch): a parked agent is the
// bare ink under its beads with the running count on its shoulder, and a teal
// arc while a monitor watches. Measured on the crew's face: teal pixels, and the
// seal's red, where the old face drew neither.
func TestFaceCarriesBeadsSealAndWatch(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	setPhase(t, s, "rr-reviewer", "replied")
	tt.Frame()
	tt.Frame()
	word, tone := s.shownWord("rr-reviewer", "done", "done")
	if word != "waiting for 1 subagent · 1 monitor" || tone != "delegating" {
		t.Fatalf("word %q tone %q", word, tone)
	}
	if got := s.faceStatus("rr-reviewer", "done"); got != "idle" {
		t.Errorf("a parked face is inked %q, not idle", got)
	}
	r, ok := tt.Find("Reviewer, " + word)
	if !ok {
		t.Fatalf("no Reviewer face on the crew: %q", tt.Texts())
	}
	k := InkOf(s.Skin, false)
	watch, seal := countNear(tt, r, k.Watch), countNear(tt, r, k.Wait)
	if watch < 8 {
		t.Errorf("no watch arc on the face: %d teal pixels", watch)
	}
	if seal < 8 {
		t.Errorf("no seal or beads on the face: %d red pixels", seal)
	}
	// Offline: no seal, no watch, no beads.
	setPhase(t, s, "rr-reviewer", "offline")
	tt.Frame()
	r, ok = tt.Find("Reviewer, offline")
	if !ok {
		t.Fatalf("no offline Reviewer: %q", tt.Texts())
	}
	if n := countNear(tt, r, k.Watch); n > 2 {
		t.Errorf("an offline face still watches: %d teal pixels", n)
	}
}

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
