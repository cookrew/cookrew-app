package app

import (
	"math"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// The zoom between its stops on a live store (m15_tween.go): a stop's page at
// rest is the page it always was, a move between stops walks the renderer's
// path and lands with the scene at that stop's camera, and a reader who asked
// for less motion is given the cut it had before. The desk's fixture has no
// workspaces, so the crew is empty: what is walked is the path itself, the
// camera, and the pages' own fades.

// aCrew gives the store a local machine with one workspace and three agents
// (its own ids: dotted capitals, Chinese, emoji), in front.
func aCrew(s *Store) string {
	const wsID = "ws-m15"
	wss := []FleetWorkspace{{ID: wsID, Name: "M15", Agents: []FleetAgent{
		{ID: "İstanbul", Name: "İstanbul", Harness: "claude", Orch: true},
		{ID: "代理", Name: "代理", Harness: "codex"},
		{ID: "🦊fox", Name: "🦊fox", Harness: "shell"},
	}}}
	if local := s.localMachine(); local != nil && local.Snapshot != nil {
		local.Snapshot.Workspaces = wss
	} else {
		s.Machines = append([]Machine{{ID: "m15", Local: true, Online: true, Snapshot: &FleetSnapshot{Workspaces: wss}}}, s.Machines...)
	}
	s.List.Workspaces = []WorkspaceMeta{{ID: wsID}}
	s.List.ActiveID = wsID
	return wsID
}

func TestM15StopsWalk(t *testing.T) {
	src := newDeskSource(t, true)
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)

	// At rest, the workspaces stop: no motion, and the value is the stop's.
	r.s.goStop(StopWorkspaces)
	r.tt.Frame()
	if r.s.m15Moving() {
		t.Fatalf("at rest the zoom still moves: v=%v target=%v", r.s.m15.m.V, r.s.m15.m.Target().V)
	}
	if v := r.s.m15.m.V; math.Abs(v-(-1)) > 1e-9 {
		t.Fatalf("the workspaces stop is not v=-1: %v", v)
	}

	// To the crew: the path walks −1 → 1 frame by frame, never jumping,
	// never back, and lands exactly. The clock is the renderer's own: 16 ms a
	// frame (the motion itself is the zoom package's, asked of the TS there).
	r.s.goStop(StopAgents)
	r.s.m15Aim()
	if r.s.m15.m.Target().V != 1 {
		t.Fatalf("the crew is not the target: %v", r.s.m15.m.Target().V)
	}
	seen := r.s.m15.m.V
	frames := 0
	now := 1_700_000_000.0
	for ; frames < 2000; frames++ {
		now += 16.667
		r.s.m15.m.Step(now, r.s.m15.m.Target(), false)
		v := r.s.m15.m.V
		if v < seen-1e-9 {
			t.Fatalf("the walk went backwards: %v after %v", v, seen)
		}
		seen = v
		if v == 1 {
			break
		}
	}
	if r.s.m15.m.V != 1 {
		t.Fatalf("the walk never landed: v=%v", r.s.m15.m.V)
	}
	if frames < 8 || frames > 900 {
		t.Fatalf("the walk took %d frames: not the renderer's 90 ms approach", frames)
	}
	// The stage's own frame, once, at the stop: the page is its own page.
	r.s.m15Move(1180, 900-HeaderH, false)

	// Landed: the scene is the crew's own camera (fitCam of its box), exactly.
	const w, h = 1180.0, 900.0 - HeaderH
	crew := zoom.CrewOf(nil, false, r.s.crewCols, nil)
	rest := fitCam(crew.Box, w, h)
	if math.Abs(r.s.m15.frame.Scene.S-rest.S) > 1e-6 || math.Abs(r.s.m15.frame.Scene.Oy-rest.Oy) > 1e-6 {
		t.Fatalf("the landed scene is %+v, the crew's camera %+v", r.s.m15.frame.Scene, rest)
	}
	if op := r.s.m15PageOpacity(StopAgents); op < 1 {
		t.Fatalf("the crew's page shows %v at rest", op)
	}

	// Out again, to the devices: the walk goes down the same path.
	r.s.goStop(StopDevices)
	r.tt.Frame()
	if r.s.m15.m.Target().V != -2 {
		t.Fatalf("the devices are not the target: %v", r.s.m15.m.Target().V)
	}
	// Down the same path, on the clock the renderer's frames keep.
	for i := 0; i < 900 && r.s.m15.m.V != -2; i++ {
		r.s.m15.m.Step(1_700_010_000.667+16.667*float64(i), r.s.m15.m.Target(), false)
	}
	r.s.m15Move(1180, 900-HeaderH, false)
	if f := r.s.m15.frame; f.Scene.S <= 0 || f.Device.S <= 0 || f.Devices.S <= 0 {
		t.Fatalf("the devices' frame has no cameras: %+v", f)
	}
	if op := r.s.m15PageOpacity(StopDevices); op < 0.999 {
		t.Fatalf("the devices' page shows %v at rest", op)
	}
}

// Between the workspaces and the crew, a face is out of the machine's fan:
// where the frame has it, on the way, and small — and it is at its row place
// once the crew has arrived.
func TestM15FacesLeaveTheFan(t *testing.T) {
	src := newDeskSource(t, true)
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)
	const w, h = 1180.0, 900.0 - HeaderH
	r.s.goStop(StopAgents)
	r.s.m15Aim()
	crew := zoom.CrewOf([]zoom.Agent{{ID: "İstanbul", Orch: true}, {ID: "代理"}, {ID: "🦊fox"}}, false, r.s.crewCols, nil)
	rest := fitCam(crew.Box, w, h)

	// One frame out: the face is where the fan on the machine has it, which is
	// a few units either side of the tile's centre, not a row's step out.
	r.s.m15.m.Step(1_700_000_016.667, r.s.m15.m.Target(), false)
	r.s.m15Move(w, h, false)
	f := r.s.m15FaceOf("İstanbul", rest)
	if f == nil {
		t.Fatalf("one frame out, the face is already in its row")
	}
	if math.Abs(f.X) > 200 || math.Abs(f.Y) > 200 {
		t.Fatalf("one frame out, the face is at (%v, %v): not on the machine", f.X, f.Y)
	}
	if v := r.s.m15.m.V; v <= -1 || v >= 1 {
		t.Fatalf("one frame out the zoom is at %v: neither on the machine nor at the crew", v)
	}

	// Landed: the face is in its row, at the crew's own places, and nothing
	// overrides it.
	for i := 0; i < 900 && r.s.m15.m.V != 1; i++ {
		r.s.m15.m.Step(1_700_001_000.667+16.667*float64(i), r.s.m15.m.Target(), false)
	}
	r.s.m15Move(w, h, false)
	if g := r.s.m15FaceOf("İstanbul", rest); g != nil {
		t.Fatalf("at the crew the face is still on its way: %+v", *g)
	}
	// And the frame's camera is the fit the page is drawn at: the override,
	// applied to a row place, would not move it.
	if math.Abs(r.s.m15.frame.Scene.S-rest.S) > 1e-6 {
		t.Fatalf("the landed camera %v is not the crew's %v", r.s.m15.frame.Scene.S, rest.S)
	}
}

// A reader who asked for less motion gets the cut: no walk, and the stop at once.
func TestM15ReducedMotionCuts(t *testing.T) {
	src := newDeskSource(t, true)
	r, cancel := runDesk(t, src)
	defer cancel()
	r.tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)
	r.s.goStop(StopAgents)
	r.tt.Frame()
	if r.s.m15Moving() || r.s.m15.m.V != 1 {
		t.Fatalf("with less motion the zoom walks: v=%v", r.s.m15.m.V)
	}
	if r.s.m15PageOpacity(StopAgents) != 1 {
		t.Fatalf("with less motion a page fades: %v", r.s.m15PageOpacity(StopAgents))
	}
}

// A cut across the two paths (the crew to the artifacts) arrives out of the
// paper, and is all there after the renderer's 220 ms.
func TestM15CutFadesIn(t *testing.T) {
	src := newDeskSource(t, true)
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)
	r.s.goStop(StopAgents)
	r.s.m15Aim()
	now := 1_700_000_000.0
	for ; r.s.m15.m.V != 1 && now < 1_700_004_000; now += 16.667 {
		r.s.m15.m.Step(now, r.s.m15.m.Target(), false)
	}
	r.s.goStop(StopArtifacts)
	r.s.m15Aim()
	r.s.m15Move(1180, 900-HeaderH, false)
	if r.s.m15Cut() >= 1 {
		t.Fatalf("the cut is already over on its first frame")
	}
	if r.s.m15PageOpacity(StopArtifacts)*float32(r.s.m15Cut()) >= 1 {
		t.Fatalf("the arriving page is all there at once")
	}
	// The fade is the renderer's 220 ms, read off the clock the frame ran on.
	r.s.m15.now = r.s.m15.ghost + zoom.M15GhostMS/2
	if c := r.s.m15Cut(); c <= 0 || c >= 1 {
		t.Fatalf("half-way through the cut the view is %v", c)
	}
	r.s.m15.now = r.s.m15.ghost + zoom.M15GhostMS
	if r.s.m15Cut() < 1 {
		t.Fatalf("the cut never ends: %v", r.s.m15Cut())
	}
}

// The wall pans while the finger is down, not only when it is lifted
// (WorkspaceWall · onPointerMove), and the row eases from where it stood.
func TestM15WallPansLive(t *testing.T) {
	s, _, tt, _ := shellTester(t)
	s.openWorkspaceWall()
	tt.Frame()
	if s.wall == nil {
		t.Fatal("no wall")
	}
	pick := func() int { return s.wall.pick }
	before := pick()
	// A press on a screen, then a drag left by more than a step: the row has
	// panned before the finger is lifted.
	tt.Press(700, 300)
	tt.Move(560, 300)
	tt.Frame()
	if pick() == before {
		t.Fatalf("the row did not pan with the finger: pick %d", pick())
	}
	mid := pick()
	tt.Release(560, 300)
	tt.Frame()
	if pick() != mid {
		t.Fatalf("the release moved the pick on: %d after %d", pick(), mid)
	}
	if s.wall.leaving != "" {
		t.Fatal("a swipe's release opened a workspace")
	}
}

// The row eases from where it stood at the pick before, on the stylesheet's
// curve (workspace-wall.css · .cr-wsw-screen), and forgets that place after.
func TestM15WallRowEases(t *testing.T) {
	wall := &workspaceWall{screens: []wallScreen{{wallFace: wallFace{ID: "a"}}, {wallFace: wallFace{ID: "b"}, X: 300, Z: -40, Rotate: -34, Scale: 0.94}}}
	wall.pick = 0
	// A pick to the neighbour: b goes from 300 back to the middle, squared up.
	wall.from = map[string][4]float64{"a": {0, 0, 0, 1}, "b": {300, -40, -34, 0.94}}
	wall.easeAt = time.Now()
	screens := []wallScreen{{wallFace: wallFace{ID: "b"}, X: -300, Scale: 1}}
	wall.wallEase(screens, 150)
	half := screens[0]
	if half.From[0] != 300 || half.Ease != 150 {
		t.Fatalf("no place to ease from: %+v", half)
	}
	// The curve, not a straight line: cubic-bezier(.22,.72,.24,1) is well past
	// half at the middle of the move (the stylesheet's own ease-out).
	k := zoom.M15WallMove(150)
	if k <= 0.5 {
		t.Fatalf("the stylesheet's curve is %v at its middle: not the ease-out it is", k)
	}
	if math.Abs(half.X-(-300+600*(1-k))) > 1e-9 {
		t.Fatalf("x eased to %v, the curve says %v", half.X, -300+600*(1-k))
	}
	// Past 300 ms the row is where it goes, and the place it came from is gone.
	screens[0] = wallScreen{wallFace: wallFace{ID: "b"}, X: -300, Scale: 1}
	wall.wallEase(screens, 300)
	if screens[0].X != -300 || !wall.easeAt.IsZero() || wall.from != nil {
		t.Fatalf("past the move: %+v, easeAt %v", screens[0], wall.easeAt)
	}
}

// A face's moving parts are cut out of its drawing, and only a phase that
// moves has any: a working ring, a waiting ring and glyph; all else whole.
func TestM15FaceCuts(t *testing.T) {
	for _, status := range []string{"idle", "done", "failed", "offline"} {
		f := FaceOf("İstanbul🦊", "claude", status, false, "large")
		l := m15CutFace(f.Markup, status)
		if l.base != f.Markup || l.glyph != "" || l.ring != "" {
			t.Fatalf("%s: a face that does not move was cut (glyph %d, ring %d)", status, len(l.glyph), len(l.ring))
		}
	}
	working := FaceOf("代理", "claude", "working", false, "large")
	if l := m15CutFace(working.Markup, "working"); l.ring == "" || l.base == working.Markup {
		t.Fatalf("a working face has no ring to turn (ring %d)", len(l.ring))
	}
	waiting := FaceOf("🦊fox", "claude", "waiting", true, "large")
	l := m15CutFace(waiting.Markup, "waiting")
	if l.ring == "" || l.glyph == "" {
		t.Fatalf("a waiting face has no ring and glyph to blink (ring %d glyph %d)", len(l.ring), len(l.glyph))
	}
	// Every cut is a drawing of its own, in the face's box (the markup is a
	// fragment; m15SVGOf puts the face's own box round it).
	for _, part := range []string{l.base, l.glyph, l.ring} {
		if strings.TrimSpace(part) == "" || m15SVGOf(waiting, part) == nil {
			t.Fatalf("a cut does not parse: %.40s", part)
		}
	}
	if m15SVGOf(waiting, l.ring) == nil || m15SVGOf(waiting, l.ring) != m15SVGOf(waiting, l.ring) {
		t.Fatal("a cut is not parsed once and kept")
	}
	// A phase that moves asks the stage's clock for the next frame; one that does not never does.
	if !m15FaceLive("working") || !m15FaceLive("waiting") || m15FaceLive("idle") {
		t.Fatal("the phases that move are working and waiting")
	}
}

// A frame cuts no face (owner 12-10, Android: the page lagged the finger). A phone's bar
// draws the live faces on every screen, and a finger panning asks a frame each refresh:
// each phase of a face is cut and parsed once, and every frame after takes the same layers.
func TestM15FaceLayersKept(t *testing.T) {
	f := FaceOf("Kept", "claude", "working", false, "large")
	for _, status := range []string{"working", "waiting", "idle"} {
		l := m15LayersOf(f, status)
		if l != m15LayersOf(f, status) {
			t.Fatalf("%s: the face was cut again", status)
		}
		want := m15CutFace(f.Markup, status)
		if l.base != want.base || l.glyph != want.glyph || l.ring != want.ring {
			t.Fatalf("%s: the kept layers are not the face's cut", status)
		}
		if l.parsed == nil || l.parsed.SVG != m15SVGOf(f, l.base) || l.parsed.Markup != f.Markup {
			t.Fatalf("%s: the base is not the face's parsed cut", status)
		}
		if (l.ring != "") != (l.ringSVG != nil) || (l.glyph != "") != (l.glyphSVG != nil) {
			t.Fatalf("%s: a moving part is not parsed with the layers", status)
		}
	}
	if m15LayersOf(f, "idle") != m15LayersOf(f, "done") {
		t.Fatal("phases that do not move keep one whole drawing")
	}
	allocs := testing.AllocsPerRun(50, func() { m15LayersOf(f, "working") })
	if allocs != 0 {
		t.Fatalf("taking a kept face allocates %.0f times", allocs)
	}
}
