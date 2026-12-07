package app

import (
	"encoding/json"
	"testing"
	"time"
)

// Owner, 12-07: an agent's cursor follows its run state. Shown while it runs
// (thinking, working, waiting), gone when it rests (replied, idle, offline),
// with no held cursor left behind; nothing comes back after a restart.

// runState is a cursor with its agent's state read in, as drawCursors reads it.
func runState(cur agentCursor, known, running bool, restAt time.Time) agentCursor {
	cur.Known, cur.Running, cur.RestAt = known, running, restAt
	return cur
}

func TestARunningAgentsCursorNeverLeavesOnAClock(t *testing.T) {
	plain := withSignal(nil, sig("a", "click", 100, 100, nil), t0)[0]
	held := withSignal(nil, heldSig("q"), t0)[0]
	late := t0.Add(10 * cursorLeaveAfter)
	for _, cur := range []agentCursor{plain, held} {
		running := runState(cur, true, true, time.Time{})
		if got := running.phaseAt(t0.Add(time.Second)); got != cursorActive {
			t.Errorf("%s just acted: %v", cur.Agent, got)
		}
		if got := running.phaseAt(late); got != cursorParked {
			t.Errorf("%s running ten minutes on: %v, want parked", cur.Agent, got)
		}
	}
}

func TestAnAgentAtRestFadesAndLeavesNothingHeld(t *testing.T) {
	held := withSignal(nil, heldSig("q"), t0)[0]
	rest := t0.Add(2 * time.Minute)
	cur := runState(held, true, false, rest)
	if got := cur.phaseAt(rest.Add(-time.Second)); got != cursorParked {
		t.Fatalf("still parked on its row until the moment it rests: %v", got)
	}
	if got := cur.phaseAt(rest); got != cursorFading {
		t.Fatalf("at rest: %v, want fading", got)
	}
	if a := cur.alphaAt(rest.Add(cursorFade / 2)); a <= 0 || a >= 0.45 {
		t.Fatalf("half way through the fade of a parked cursor: alpha %v", a)
	}
	if got := cur.phaseAt(rest.Add(cursorFade)); got != cursorResting || cur.alphaAt(rest.Add(cursorFade)) != 0 {
		t.Fatalf("after the fade: %v", got)
	}
	placed := layoutCursors([]agentCursor{cur}, func(string) string { return "Quinn" }, 1000, 500, rest.Add(cursorFade/2), false)
	if len(placed) != 1 || placed[0].BoxVisible {
		t.Fatalf("fading, the row's outline is gone at once: %+v", placed)
	}
	if got := layoutCursors([]agentCursor{cur}, func(string) string { return "Quinn" }, 1000, 500, rest.Add(cursorFade), false); len(got) != 0 {
		t.Fatalf("a resting cursor is not drawn: %+v", got)
	}
	// Resting is kept (its next run shows it again), not dropped like a gone one.
	if len(liveCursors([]agentCursor{cur}, rest.Add(time.Hour))) != 1 {
		t.Fatal("a resting cursor was dropped")
	}
}

func TestAnActionAheadOfItsTurnsPushStillShows(t *testing.T) {
	cur := runState(withSignal(nil, sig("a", "click", 100, 100, nil), t0)[0], true, false, t0.Add(-time.Minute))
	if got := cur.phaseAt(t0.Add(time.Second)); got != cursorActive {
		t.Fatalf("acted after its last rest, the push not here yet: %v", got)
	}
	if got := cur.phaseAt(t0.Add(cursorLagGrace + cursorFade)); got != cursorResting {
		t.Fatalf("no push came: %v", got)
	}
}

func TestAnAgentNoTurnIsKnownForKeepsTheOldClock(t *testing.T) {
	cur := withSignal(nil, sig("a", "click", 100, 100, nil), t0)[0]
	if cur.phaseAt(t0.Add(cursorLeaveAfter-time.Millisecond)) != cursorParked || cur.phaseAt(t0.Add(cursorLeaveAfter)) != cursorGone {
		t.Fatal("unknown agent: parked a minute, then gone")
	}
}

// (1)–(3) through the store, as the app gets them: signals, then turn pushes.
func TestCursorsFollowTheirAgentsTurnPushes(t *testing.T) {
	s, _, _ := cursorPage(t)
	shown := func() map[string]bool {
		out := map[string]bool{}
		for _, p := range layoutCursors(s.withRunState(s.use.cursors["c1"]), s.cursorName, cursorPageW, cursorPageH, time.Now(), false) {
			out[p.Agent] = true
		}
		return out
	}
	s.putActivity(Activity{TerminalID: "atlas", Phase: "thinking", Agent: true})
	s.putActivity(Activity{TerminalID: "quinn", Phase: "thinking", Agent: true})
	then := time.Now().Add(-2 * time.Minute)
	s.applyUseSignal(json.RawMessage(signalJSON("atlas", "click", 300, 160, "")), then)
	s.applyUseSignal(json.RawMessage(signalJSON("quinn", "fill", 960, 400,
		`,"box":{"x":40,"y":380,"width":1100,"height":40},"label":"L5 · Fix the login","own":true`)), then)
	if got := shown(); !got["atlas"] || !got["quinn"] {
		t.Fatalf("both running two minutes on: %v", got)
	}
	for _, cur := range s.use.cursors["c1"] {
		if cur.Known || cur.Running || !cur.RestAt.IsZero() {
			t.Fatalf("run state leaked into the stored cursor: %+v", cur)
		}
	}
	// (3) Atlas replies: only Quinn shows, once the fade is over.
	s.putActivity(Activity{TerminalID: "atlas", Phase: "replied", Agent: true})
	s.use.restAt["atlas"] = time.Now().Add(-cursorFade)
	if got := shown(); got["atlas"] || !got["quinn"] {
		t.Fatalf("atlas at rest: %v", got)
	}
	img := renderCursorPage(s)
	keepShot(t, "run-state-one-idle", img)
	for _, p := range layoutCursors(s.withRunState(s.use.cursors["c1"]), s.cursorName, cursorPageW, cursorPageH, time.Now(), false) {
		if p.Agent == "quinn" && !inkNearLoose(img, cursorInk(p.Hue), int(p.ChipX)+8, int(p.ChipY)+8, 6) {
			t.Error("quinn's chip is not drawn")
		}
	}
	// (1) Atlas starts again: shown on the next push, parked where it was.
	s.putActivity(Activity{TerminalID: "atlas", Phase: "thinking", Agent: true})
	if got := shown(); !got["atlas"] {
		t.Fatalf("atlas running again: %v", got)
	}
	// (2) Quinn goes idle: its row's outline goes at once.
	s.putActivity(Activity{TerminalID: "quinn", Phase: "idle", Agent: true})
	for _, p := range layoutCursors(s.withRunState(s.use.cursors["c1"]), s.cursorName, cursorPageW, cursorPageH, time.Now(), false) {
		if p.Agent == "quinn" && (p.Phase != cursorFading || p.BoxVisible) {
			t.Fatalf("quinn idle: %v, outline %v", p.Phase, p.BoxVisible)
		}
	}
}

// (4) A restarted app has no cursors: they are never saved, and the daemon
// replays no signal. An idle agent then starting holds nothing to show.
func TestARestartBringsNoCursorBack(t *testing.T) {
	s, _, _ := cursorPage(t)
	s.putActivity(Activity{TerminalID: "quinn", Phase: "idle", Agent: true})
	if len(s.use.cursors["c1"]) != 0 {
		t.Fatal("a fresh store has a cursor")
	}
	s.putActivity(Activity{TerminalID: "quinn", Phase: "thinking", Agent: true})
	if got := layoutCursors(s.withRunState(s.use.cursors["c1"]), s.cursorName, cursorPageW, cursorPageH, time.Now(), false); len(got) != 0 {
		t.Fatalf("a cursor out of nowhere: %+v", got)
	}
}

// (5) The same frame in both skins: the running agent drawn, the resting one not.
func TestRunStateCursorsInBothSkins(t *testing.T) {
	for _, skin := range []string{"poi", "glass"} {
		s, _, _ := cursorPage(t)
		s.Skin = skin
		s.Activity = map[string]Activity{"quinn": {Phase: "working"}, "atlas": {Phase: "idle"}}
		then := time.Now().Add(-2 * time.Minute)
		s.applyUseSignal(json.RawMessage(signalJSON("atlas", "click", 300, 160, "")), then)
		s.applyUseSignal(json.RawMessage(signalJSON("quinn", "fill", 960, 400,
			`,"box":{"x":40,"y":380,"width":1100,"height":40},"label":"L5 · Fix the login","own":true`)), then)
		img := renderCursorPage(s)
		keepShot(t, "run-state-"+skin, img)
		placed := layoutCursors(s.withRunState(s.use.cursors["c1"]), s.cursorName, cursorPageW, cursorPageH, time.Now(), false)
		if len(placed) != 1 || placed[0].Agent != "quinn" {
			t.Fatalf("%s: %+v", skin, placed)
		}
		if !inkNearLoose(img, cursorInk(placed[0].Hue), int(placed[0].ChipX)+8, int(placed[0].ChipY)+8, 6) {
			t.Errorf("%s: quinn's chip is not drawn", skin)
		}
	}
}
