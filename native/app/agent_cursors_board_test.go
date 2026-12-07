package app

import (
	"encoding/json"
	"testing"
	"time"
)

// Owner, 12-07 13:43: on the TODO board an agent's cursor stays on the line it
// holds for as long as it runs, not only after it acted there.

func holdJSON(agent string, rowY float64, label string) string {
	return `{"agent":"` + agent + `","card":"c1","use":"browser","verb":"hold","at":1,"own":true,` +
		`"point":{"x":580,"y":` + ftoa(rowY+20) + `},"viewport":{"width":1180,"height":760},` +
		`"box":{"x":40,"y":` + ftoa(rowY) + `,"width":1100,"height":40},"label":"` + label + `"}`
}

func releaseJSON(agent string) string {
	return `{"agent":"` + agent + `","card":"c1","use":"browser","verb":"hold","at":1,"point":null,"viewport":null,"box":null,"label":null,"own":false}`
}

func boardStore(t *testing.T) *Store {
	t.Helper()
	s, _, _ := cursorPage(t)
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "c1", Kind: "browser", Name: "TODO", URL: "http://127.0.0.1:5410/d/team"})
	return s
}

func shownOn(s *Store, now time.Time) map[string]placedCursor {
	out := map[string]placedCursor{}
	for _, p := range layoutCursors(s.withRunState(s.cursorsOn("c1", now)), s.cursorName, cursorPageW, cursorPageH, now, false) {
		out[p.Agent] = p
	}
	return out
}

// B1, B3: held, never acted on the board in this app's life: parked on its
// line while it runs, faded when it rests, back on the same line when it runs.
func TestAHolderIsParkedOnItsLineWhileItRuns(t *testing.T) {
	s := boardStore(t)
	now := time.Now()
	s.putActivity(Activity{TerminalID: "quinn", Phase: "thinking", Agent: true})
	s.applyUseSignal(json.RawMessage(holdJSON("quinn", 380, "L5 · Fix the login")), now)
	got := shownOn(s, now.Add(10*time.Second)) // the daemon says it again every 10 s
	q, ok := got["quinn"]
	if !ok || q.Phase != cursorParked || !q.BoxVisible || q.Box.Y != 0.5 || chipWords(q.Name, q.agentCursor) != "Quinn · L5 · Fix the login" {
		t.Fatalf("quinn: %+v", got)
	}
	if q.Hue != hueOf("quinn") {
		t.Fatalf("hue %d, the row's Who is %d", q.Hue, hueOf("quinn"))
	}
	s.putActivity(Activity{TerminalID: "quinn", Phase: "idle", Agent: true})
	s.use.restAt["quinn"] = now.Add(-cursorFade)
	if _, ok := shownOn(s, now)["quinn"]; ok {
		t.Fatal("quinn at rest is still drawn")
	}
	s.putActivity(Activity{TerminalID: "quinn", Phase: "thinking", Agent: true})
	if q, ok := shownOn(s, now)["quinn"]; !ok || q.Box.Y != 0.5 {
		t.Fatalf("running again, not back on its line: %+v", q)
	}
}

// B4, B5: three holders, three cursors on their own lines; a release takes one away.
func TestEachHolderOnItsOwnLineAndAReleaseEndsIt(t *testing.T) {
	s := boardStore(t)
	now := time.Now()
	for i, a := range []string{"atlas", "quinn", "remy"} {
		s.putActivity(Activity{TerminalID: a, Phase: "working", Agent: true})
		s.applyUseSignal(json.RawMessage(holdJSON(a, float64(80+i*60), "L"+ftoa(float64(i+1))+" · task")), now)
	}
	got := shownOn(s, now)
	if len(got) != 3 {
		t.Fatalf("%d cursors", len(got))
	}
	for i, a := range []string{"atlas", "quinn", "remy"} {
		if p := got[a]; p.Box == nil || !nearF(p.Box.Y, float64(80+i*60)/760) || p.Hue != hueOf(a) {
			t.Errorf("%s: %+v", a, p)
		}
	}
	img := renderCursorPage(s)
	keepShot(t, "board-three-holders", img)
	for _, p := range got {
		if !inkNearLoose(img, cursorInk(p.Hue), int(p.ChipX)+8, int(p.ChipY)+8, 6) {
			t.Errorf("%s's chip is not drawn", p.Agent)
		}
	}
	s.applyUseSignal(json.RawMessage(releaseJSON("quinn")), now)
	if _, ok := shownOn(s, now)["quinn"]; ok {
		t.Fatal("a released line still has its cursor")
	}
	// A hold the daemon stopped saying (its page closed) is not believed.
	if len(shownOn(s, now.Add(holdStale))) != 0 {
		t.Fatal("stale holds are drawn")
	}
}

// Rule 4 and B6: acting, the cursor is where it acts; then it goes back to its
// own line, never resting on a line it does not hold.
func TestAnActingCursorGoesBackToItsOwnLine(t *testing.T) {
	s := boardStore(t)
	now := time.Now()
	s.putActivity(Activity{TerminalID: "atlas", Phase: "thinking", Agent: true})
	s.putActivity(Activity{TerminalID: "pike", Phase: "thinking", Agent: true})
	s.applyUseSignal(json.RawMessage(holdJSON("atlas", 200, "L2 · Atlas's line")), now)
	// Atlas fills Pike's row (a refused claim); Pike holds nothing and fills too.
	s.applyUseSignal(json.RawMessage(signalJSON("atlas", "fill", 900, 400, `,"box":{"x":40,"y":380,"width":1100,"height":40},"label":"L5 · Pike's line","own":true`)), now)
	s.applyUseSignal(json.RawMessage(signalJSON("pike", "fill", 900, 400, `,"box":{"x":40,"y":380,"width":1100,"height":40},"label":"L5 · Pike's line","own":true`)), now)
	got := shownOn(s, now.Add(time.Second))
	if a := got["atlas"]; a.Box == nil || !nearF(a.Box.Y, 380.0/760) {
		t.Fatalf("acting, atlas is where it acts: %+v", a)
	}
	later := shownOn(s, now.Add(cursorDimAfter))
	if a := later["atlas"]; a.Box == nil || !nearF(a.Box.Y, 200.0/760) || a.Label != "L2 · Atlas's line" {
		t.Fatalf("atlas did not go back to its line: %+v", a)
	}
	if _, ok := later["pike"]; ok {
		t.Fatal("pike, holding nothing, rests on a line it does not hold")
	}
}

// A card that is no board keeps every cursor as before.
func TestCardsThatAreNoBoardAreUntouched(t *testing.T) {
	list := withSignal(nil, sig("a", "click", 100, 100, nil), t0)
	if got := cursorsWithHolds(list, nil, false, t0.Add(time.Minute)); len(got) != 1 || got[0].X != list[0].X {
		t.Fatalf("%+v", got)
	}
}
