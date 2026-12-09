package app

import (
	"encoding/json"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The Agents stop's live agents stand as slips over the crew (crew_slips.go).

func slipsStore(t *testing.T) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, _, _, cancel := deepStore(t)
	s.slips.force = true
	s.p6.faceAt = func() float64 { return 0 }
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	atRest(t, s, tt)
	return s, tt, cancel
}

// liveAndResting is one live agent of the fixture's crew and one resting one.
func liveAndResting(t *testing.T, s *Store) (FleetAgent, FleetAgent) {
	t.Helper()
	ws := s.openWorkspace()
	var live, idle *FleetAgent
	for i, a := range ws.Agents {
		if s.slipLive(a) && live == nil {
			live = &ws.Agents[i]
		}
		if !s.slipLive(a) && a.Phase != "offline" && idle == nil {
			idle = &ws.Agents[i]
		}
	}
	if live == nil || idle == nil {
		t.Fatalf("the fixture's crew needs a live and a resting agent: %+v", ws.Agents)
	}
	return *live, *idle
}

func hasLabel(tt *ui.Tester, label string) bool {
	_, ok := tt.Find(label)
	return ok
}

// A live agent stands as a slip over the crew; a resting one stays in the crew, under it.
func TestSlipsStandOverTheCrew(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	live, idle := liveAndResting(t, s)
	slip, rest := findFace(t, tt, live.Name), findFace(t, tt, idle.Name)
	if slip.Y >= rest.Y {
		t.Fatalf("the slip (y %v) is not over the crew (y %v)", slip.Y, rest.Y)
	}
}

// The first press on a face opens its slip, the second goes to its full view.
func TestSlipFaceOpensThenGoesFull(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	live, _ := liveAndResting(t, s)
	tt.ClickAt(centre(findFace(t, tt, live.Name)))
	settle(tt)
	if s.slips.open != live.ID || s.full != "" {
		t.Fatalf("after one press: open %q full %q", s.slips.open, s.full)
	}
	if !hasLabel(tt, "Close") && !hasLabel(tt, "Read, and let it rest") {
		t.Fatalf("the open slip has no round end to close it: %q", tt.Texts())
	}
	tt.ClickAt(centre(findFace(t, tt, live.Name)))
	settle(tt)
	if s.full != live.ID {
		t.Fatalf("the second press did not go to the full view: full %q", s.full)
	}
}

// A resting face pressed in the crew comes up as an open slip; closing it puts it back.
func TestRestingFaceComesUpOpen(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	_, idle := liveAndResting(t, s)
	before := findFace(t, tt, idle.Name)
	tt.ClickAt(centre(before))
	settle(tt)
	if s.slips.open != idle.ID {
		t.Fatalf("the resting face did not open: %q", s.slips.open)
	}
	if up := findFace(t, tt, idle.Name); up.Y >= before.Y {
		t.Fatalf("the resting face did not come up: y %v, was %v", up.Y, before.Y)
	}
	s.slipClose()
	settle(tt)
	if s.slips.open != "" || s.slipLive(idle) {
		t.Fatal("closed, the resting agent still stands as a slip")
	}
}

// An agent asked with cookrew ask names its asker on its prompt line; an ask of an
// earlier turn does not.
func TestSlipNamesItsAsker(t *testing.T) {
	s, _, cancel := slipsStore(t)
	defer cancel()
	ws := s.openWorkspace()
	if len(ws.Agents) < 2 {
		t.Fatal("the fixture needs two agents")
	}
	a, b := ws.Agents[0], ws.Agents[1]
	if got := s.slipSender(ws, b); got != nil {
		t.Fatalf("no ask yet, sender %q", got.Name)
	}
	now := float64(time.Now().UnixMilli())
	s.heardCableSignal(json.RawMessage(fmt.Sprintf(`{"from":%q,"to":%q,"kind":"ask","at":%v}`, a.ID, b.ID, now)))
	if act := s.activityOf(b); act != nil && act.TurnStartedAt != nil && *act.TurnStartedAt > now+slipAskWindow {
		t.Skip("the fixture's turn starts after now")
	}
	if got := s.slipSender(ws, b); got == nil || got.ID != a.ID {
		t.Fatalf("the asker is not named: %v", got)
	}
	s.heardCableSignal(json.RawMessage(fmt.Sprintf(`{"from":%q,"to":%q,"kind":"answer","at":%v}`, b.ID, a.ID, now)))
	if got := s.slipSender(ws, a); got != nil {
		t.Fatalf("an answer is not an ask: %q", got.Name)
	}
}

// The crew under the slips: the most recently rested first, the offline last.
func TestCrewUnderSlipsMostRecentFirst(t *testing.T) {
	s := &Store{}
	t1, t2, t3 := 1000.0, 3000.0, 2000.0
	ws := &FleetWorkspace{Agents: []FleetAgent{
		{ID: "a", Phase: "idle", PhaseSince: &t1},
		{ID: "b", Phase: "offline", PhaseSince: &t2},
		{ID: "c", Phase: "idle", PhaseSince: &t3},
	}}
	live, rest := s.slipSplit(ws)
	if len(live) != 0 {
		t.Fatalf("no one is live: %v", live)
	}
	got := ""
	for _, a := range rest.Agents {
		got += a.ID
	}
	if got != "cab" {
		t.Fatalf("crew order %q, want cab", got)
	}
}

// TestSlipsShot draws the stop to PNGs when SLIPS_SHOT names a folder (a look, not a check).
func TestSlipsShot(t *testing.T) {
	dir := os.Getenv("SLIPS_SHOT")
	if dir == "" {
		t.Skip("SLIPS_SHOT not set")
	}
	save := func(tt *ui.Tester, name string) {
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	s, tt, cancel := slipsStore(t)
	defer cancel()
	save(tt, "1-closed.png")
	live, _ := liveAndResting(t, s)
	tt.ClickAt(centre(findFace(t, tt, live.Name)))
	settle(tt)
	save(tt, "2-open.png")
	s.slipClose()
	tt.SetSize(390, 800)
	atRest(t, s, tt)
	save(tt, "3-phone.png")
}
