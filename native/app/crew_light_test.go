package app

import (
	"math"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// ⋯ → Agent light on the native crew (crew_light.go). Before: the row stepped
// through Hover only / Every agent / Terrain and drew nothing at all — no fold
// under a hovered face, no light at rest (PORTING.md: "the crew's hover fold …
// is not drawn natively"). The renderer's numbers are held by
// zoom/fold_oracle_test.go; these drive the real stop.

func crewLightStore(t *testing.T) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, _, _, cancel := deepStore(t)
	s.p6.faceAt = func() float64 { return 0 } // the faces' own motion held still, so pictures compare
	tt := ui.NewTester(s.View, 1180, 760)
	// Reduced motion: the fold is all the way up (or gone) on the frame after the pointer moves.
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	atRest(t, s, tt)
	if len(s.tiesOf(s.openWorkspace())) == 0 {
		t.Fatal("the fixture's crew has no ties")
	}
	return s, tt, cancel
}

func centre(r ui.Rect) (float32, float32) { return r.X + r.W/2, r.Y + r.H/2 }

func findFace(t *testing.T, tt *ui.Tester, name string) ui.Rect {
	t.Helper()
	// The crew's face is labelled "<name>, <its word>", the first so named (the dock's come after).
	label := ""
	for _, x := range tt.Texts() {
		if strings.HasPrefix(x, name+", ") {
			label = x
			break
		}
	}
	r, ok := tt.Find(label)
	if label == "" || !ok {
		t.Fatalf("no face %q: %q", name, tt.Texts())
	}
	return r
}

// Hovering a face folds the crew round it: its tied faces move out and grow,
// an untied one steps back, the fold's faces are drawn; leaving, all go back.
func TestCrewHoverFolds(t *testing.T) {
	s, tt, cancel := crewLightStore(t)
	defer cancel()
	before := map[string]ui.Rect{}
	for _, n := range []string{"Planner", "Reviewer", "Checker", "Notes"} {
		before[n] = findFace(t, tt, n)
	}
	tt.Move(centre(before["Notes"]))
	settle(tt)
	if s.hoverFace != "rr-notes" || s.m15.m.Hover.ID != "rr-notes" || s.m15.m.Hover.Amt != 1 {
		t.Fatalf("hovering Notes: face %q, motion %+v", s.hoverFace, s.m15.m.Hover)
	}
	crew := zoom.CrewOf(agentsOf(s.openWorkspace()), false, s.crewCols, s.tiesOf(s.openWorkspace()))
	fold, tieIn := s.crewFold(crew.At, s.tiesOf(s.openWorkspace()))
	if fold.FW != 1 || tieIn != 0.9 || len(fold.Faces()) == 0 {
		t.Fatalf("the fold at the crew: weight %v, ties %v, %d faces", fold.FW, tieIn, len(fold.Faces()))
	}
	// Notes is tied to Planner only: Planner rides the fold, Reviewer and Checker step back.
	if b := fold.Agent("rr-planner", crew.At["rr-planner"]).Back; b != 1 {
		t.Errorf("tied Planner steps back: %v", b)
	}
	if b := fold.Agent("rr-reviewer", crew.At["rr-reviewer"]).Back; b >= 1 {
		t.Errorf("untied Reviewer does not step back: %v", b)
	}
	moved := findFace(t, tt, "Planner")
	if moved == before["Planner"] {
		t.Errorf("Planner stands where it stood under a hovered Notes: %+v", moved)
	}
	if hov := findFace(t, tt, "Notes"); hov.W <= before["Notes"].W {
		t.Errorf("the hovered face does not rise: %v → %v wide", before["Notes"].W, hov.W)
	}
	// The pointer off the crew: every face back in its row.
	tt.Move(5, 700)
	settle(tt)
	if s.hoverFace != "" || s.m15.m.Hover.Amt != 0 {
		t.Fatalf("left the face: %q, %+v", s.hoverFace, s.m15.m.Hover)
	}
	for n, r := range before {
		if got := findFace(t, tt, n); got != r {
			t.Errorf("%s did not go back: %+v, was %+v", n, got, r)
		}
	}
}

// Each light draws its own picture of the crew: Every agent and Terrain each
// light the ties at rest, differently; Hover only draws none until a face is
// hovered — the same picture as a crew with no ties at all.
func TestCrewLightAtRest(t *testing.T) {
	s, tt, cancel := crewLightStore(t)
	defer cancel()
	ws := s.openWorkspace()
	crew := zoom.CrewOf(agentsOf(ws), false, s.crewCols, s.tiesOf(ws))
	K := fitCam(crew.Box, 1180, float64(760-s.headH()))
	// The crew's box on screen, past the faces' rows on every side.
	area := ui.Rect{X: float32(K.X(-crew.Box.W / 2)), Y: float32(K.Y(crew.Box.CY-crew.Box.H/2)) + float32(s.headH()), W: float32(crew.Box.W * K.S), H: float32(crew.Box.H * K.S)}
	shot := func(light string) uint64 {
		s.shell.light = light
		settle(tt)
		return pixelsOf(tt, area, 1180)
	}
	hover, every, terrain := shot("hover"), shot("every"), shot("terrain")
	if every == hover || terrain == hover || every == terrain {
		t.Fatalf("the lights draw alike: hover %x every %x terrain %x", hover, every, terrain)
	}
	if again := shot("hover"); again != hover {
		t.Fatal("back to Hover only, the light at rest stays")
	}
	keep := s.Workspace.Connections
	s.Workspace.Connections = nil
	if bare := shot("every"); bare != hover {
		t.Error("a crew with no ties is lit at rest")
	}
	s.Workspace.Connections = keep
	// Under a hovered fold the light at rest gives way.
	s.shell.light = "terrain"
	tt.Move(centre(findFace(t, tt, "Planner")))
	settle(tt)
	fold, tieIn := s.crewFold(crew.At, s.tiesOf(ws))
	if o := zoom.RestLightOpacity("terrain", true, tieIn, fold.FW); o != 0 {
		t.Errorf("the terrain stays under a full fold: %v", o)
	}
	if math.Abs(zoom.RestLightOpacity("terrain", true, 0.9, 0)-0.765) > 1e-9 {
		t.Error("the terrain's strength at rest is not the renderer's 0.85 × 0.9")
	}
}

// The fold gives way to an open card (the card stop), and a face hovered on
// the crew is let go when the stop changes.
func TestCrewFoldGivesWay(t *testing.T) {
	s, tt, cancel := crewLightStore(t)
	defer cancel()
	tt.Move(centre(findFace(t, tt, "Planner")))
	settle(tt)
	ws := s.openWorkspace()
	crew := zoom.CrewOf(agentsOf(ws), false, s.crewCols, s.tiesOf(ws))
	if f, _ := s.crewFold(crew.At, s.tiesOf(ws)); f.FW != 1 {
		t.Fatalf("no fold under the pointer: %v", f.FW)
	}
	s.card = "rr-reviewer"
	if f, _ := s.crewFold(crew.At, s.tiesOf(ws)); f.FW != 0 {
		t.Errorf("the fold stands over an open card: %v", f.FW)
	}
	s.card = ""
	s.goStop(StopWorkspaces)
	atRest(t, s, tt)
	if s.hoverFace != "" || s.m15.m.Hover.ID != "" {
		t.Errorf("the crew's hover outlives the stop: %q %+v", s.hoverFace, s.m15.m.Hover)
	}
}
