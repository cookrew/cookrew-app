package zoom

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// foldSvg is zoom-frame.ts · foldFacesSvg, to read the renderer's drawing
// against this port's faces: the same faces, tones and gradients.
func foldSvg(faces []FoldFace, prefix string) string {
	if len(faces) == 0 {
		return ""
	}
	c1 := func(v float64) string { return strconv.FormatFloat(v, 'f', 1, 64) }
	var defs, body strings.Builder
	for i, f := range faces {
		p0, p1, p2 := f.Pts[0], f.Pts[1], f.Pts[2]
		rim := FoldRim(f)
		white, share := FoldTone(f)
		toward := "#000"
		if white {
			toward = "#fff"
		}
		color := fmt.Sprintf("color-mix(in srgb, var(--zv-paper, var(--sumi-paper, #f4efe4)) %d%%, %s %d%%)", 100-share, toward, share)
		stop := func(at string, alpha float64) string {
			return fmt.Sprintf(`<stop offset="%s" style="stop-color:%s;stop-opacity:calc(%s * var(--zv-fold-a, 1))"/>`, at, color, strconv.FormatFloat(alpha, 'f', 2, 64))
		}
		fmt.Fprintf(&defs, `<linearGradient id="%s-%d" gradientUnits="userSpaceOnUse" x1="%s" y1="%s" x2="%s" y2="%s">%s%s%s</linearGradient>`,
			prefix, i, c1(p0.X), c1(p0.Y), c1(rim.X), c1(rim.Y), stop("0", FoldStops[0].Alpha), stop(".6", FoldStops[1].Alpha), stop("1", FoldStops[2].Alpha))
		fmt.Fprintf(&body, `<path d="M%s %sL%s %sL%s %sZ" fill="url(#%s-%d)"/>`, c1(p0.X), c1(p0.Y), c1(p1.X), c1(p1.Y), c1(p2.X), c1(p2.Y), prefix, i)
	}
	return "<defs>" + defs.String() + "</defs>" + body.String()
}

// glowSvg is the light at rest as paint draws it: terrain in one drawing, every agent each its own.
func glowSvg(mode string, at map[string]Pos, ties []Tie) string {
	switch mode {
	case "terrain":
		return foldSvg(TerrainFaces(at, ties), "zv-glow")
	case "every":
		var b strings.Builder
		for k, f := range EveryFaces(at, ties) {
			b.WriteString(foldSvg(f, fmt.Sprintf("zv-glow-%d", k)))
		}
		return b.String()
	}
	return ""
}

var svgNumRe = regexp.MustCompile(`-?\d+(?:\.\d+)?`)

// sameSvg checks two drawings are the same marks, their numbers to a tenth
// (each side rounds its own tenths: a point on a half may round either way).
func sameSvg(t *testing.T, where, want, got string) {
	t.Helper()
	if a, b := svgNumRe.ReplaceAllString(want, "#"), svgNumRe.ReplaceAllString(got, "#"); a != b {
		t.Fatalf("%s: drawing differs\nwant %.400s\n got %.400s", where, want, got)
	}
	wn, gn := svgNumRe.FindAllString(want, -1), svgNumRe.FindAllString(got, -1)
	for i := range wn {
		w, _ := strconv.ParseFloat(wn[i], 64)
		g, _ := strconv.ParseFloat(gn[i], 64)
		if math.Abs(w-g) > 0.1+1e-9 {
			t.Fatalf("%s: number %d %s ≠ %s\nwant %.400s\n got %.400s", where, i, wn[i], gn[i], want, got)
		}
	}
}

// onRoundingHalf: the renderer and the port stepped one lift to the two
// 0.05 steps either side of a half (0.325 → 0.35 or 0.3). Their hypot and
// atan2 differ in the last bit, so a lift sitting on the half may round
// either way; anything further apart is a real difference.
func onRoundingHalf(want, got, raw float64) bool {
	half := math.Floor(raw*20) + 0.5
	return math.Abs(math.Abs(want-got)-0.05) < 1e-9 && math.Abs(raw*20-half) < 1e-9
}

// TestFoldPaintOracle: the crew with ties, hovered and lit at rest in each
// way, painted by zoom-frame.ts (parity/oracle/motion.mjs · paint) and by
// M15PaintDesk — where each face goes, how big, how much of it shows, its
// lift; the light at rest and the fold's faces, and how much of each shows.
func TestFoldPaintOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(11, 12))
	type paintCase struct {
		m  M15Model
		st M15FrameState
	}
	var in []paintCase
	var cases []oracleCase
	lights := []string{"hover", "every", "terrain"}
	for i := 0; i < 1200; i++ {
		n := 1 + r.IntN(9)
		ids := r.Perm(len(m15IDs))
		var agents []Agent
		var tsAgents []map[string]any
		for j := 0; j < n; j++ {
			a := Agent{ID: m15IDs[ids[j]], Orch: r.IntN(4) == 0}
			agents = append(agents, a)
			tsAgents = append(tsAgents, map[string]any{"id": a.ID, "name": a.ID, "preset": "claude", "orch": a.Orch, "waiting": false})
		}
		// Dense ties, some twice and some to itself, as a crew's connections can be.
		ties := []Tie{}
		tsTies := []map[string]any{}
		for j := 0; j < r.IntN(2*n+2); j++ {
			tie := Tie{agents[r.IntN(n)].ID, agents[r.IntN(n)].ID}
			ties = append(ties, tie)
			tsTies = append(tsTies, map[string]any{"key": fmt.Sprint(j), "a": tie.A, "b": tie.B})
		}
		ws := []string{"w0", "w1"}
		m := M15Model{Agents: agents, Ties: ties, Workspaces: ws, Active: "w0", CrewCols: m15Pick(r, []int{0, 3, 4})}
		sv := m15Pick(r, []float64{1, 1, 1, 0.5 + r.Float64()*1.5})
		st := M15FrameState{Dir: M15Agents, SV: sv, W: 760 + float64(r.IntN(1200)), H: 480 + float64(r.IntN(700)), Light: m15Pick(r, lights)}
		if r.IntN(5) != 0 {
			st.Hover = agents[r.IntN(n)].ID
			st.HoverAmt = m15Pick(r, []float64{1, r.Float64(), 0.0005})
		}
		if r.IntN(4) == 0 {
			st.Focus = agents[r.IntN(n)].ID
		}
		in = append(in, paintCase{m, st})
		model := map[string]any{"agents": tsAgents, "items": []any{}, "links": []any{}, "ties": tsTies, "workspaces": ws, "otherMachines": 0, "active": "w0", "newest": nil}
		if m.CrewCols > 0 {
			model["crewCols"] = m.CrewCols
		}
		var focus, hover any
		if st.Focus != "" {
			focus = st.Focus
		}
		if st.Hover != "" {
			hover = map[string]any{"id": st.Hover, "amt": st.HoverAmt}
		}
		cases = append(cases, oracleCase{"paint", map[string]any{"model": model, "st": map[string]any{
			"dir": "agents", "sv": sv, "focus": focus, "leaving": nil, "leavingAmt": 0, "focusItem": nil, "w": st.W, "h": st.H, "hover": hover, "light": st.Light}}})
	}
	answers := m15AskOracle(t, cases)
	type el struct {
		T    string  `json:"t"`
		O    any     `json:"o"`
		Lift float64 `json:"lift"`
	}
	type drawing struct {
		HTML string `json:"html"`
		O    any    `json:"o"`
	}
	const px, k4 = 0.05, 0.00005
	folded, lit := 0, 0
	for i, c := range in {
		var a struct {
			Faces      map[string]struct{ Node, Av el }
			Glow, Fold drawing
		}
		if err := json.Unmarshal(answers[i], &a); err != nil {
			t.Fatal(err)
		}
		where := fmt.Sprintf("fold[%d] sv=%.4f hover=%s·%.3f light=%s", i, c.st.SV, c.st.Hover, c.st.HoverAmt, c.st.Light)
		L := M15LayoutOf(c.m)
		g := M15PaintDesk(c.m, L, c.st)
		for id, f := range a.Faces {
			gf := g.Faces[id]
			m15Near(t, where+" node "+id, f.Node.T, []float64{gf.X, gf.Y}, []float64{px, px})
			m15Opacity(t, where+" node "+id, f.Node.O, gf.O)
			m15Near(t, where+" av "+id, f.Av.T, []float64{gf.R, gf.S}, []float64{0.005, k4})
			if math.Abs(f.Av.Lift-gf.Lift) > 1e-9 && !onRoundingHalf(f.Av.Lift, gf.Lift, gf.rawLift) {
				t.Fatalf("%s lift %s: %v, port %v (raw %.17g)", where, id, f.Av.Lift, gf.Lift, gf.rawLift)
			}
		}
		// The port draws its glow as RestLight's faces; drawn as paint groups them, they are the renderer's drawing.
		if len(g.Glow) == 0 != (a.Glow.HTML == "") {
			t.Fatalf("%s: glow drawn %v, port %d faces", where, a.Glow.HTML != "", len(g.Glow))
		}
		if len(g.Glow) > 0 {
			sameSvg(t, where+" glow", a.Glow.HTML, glowSvg(c.st.Light, L.Crew.At, c.m.Ties))
			if want := RestLight(c.st.Light, L.Crew.At, c.m.Ties); len(want) != len(g.Glow) {
				t.Fatalf("%s: glow %d faces, RestLight %d", where, len(g.Glow), len(want))
			}
		}
		m15Opacity(t, where+" glow", a.Glow.O, g.GlowO)
		sameSvg(t, where+" fold", a.Fold.HTML, foldSvg(g.Fold, "zv-fold"))
		m15Opacity(t, where+" fold", a.Fold.O, g.FoldO)
		if g.FoldO > 0 && len(g.Fold) > 0 {
			folded++
		}
		if g.GlowO > 0 {
			lit++
		}
	}
	// The cases must reach what they test.
	if folded < 200 || lit < 200 {
		t.Fatalf("only %d folded and %d lit of %d", folded, lit, len(in))
	}
}
