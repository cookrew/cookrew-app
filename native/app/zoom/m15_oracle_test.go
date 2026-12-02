package zoom

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"os/exec"
	"regexp"
	"strconv"
	"testing"
)

// The renderer's zoom-path.ts, use-zoom-motion.ts's tick and zoom-frame.ts's
// paint are the reference (parity/oracle/motion.mjs): every case is asked of
// them and of this port. Path answers are equal to 1e-9; the motion is
// compared frame by frame; paint is compared through the transforms it writes,
// at their own precision (toFixed(1) for px, toFixed(4) for scales).

func m15AskOracle(t *testing.T, cases []oracleCase) []json.RawMessage {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../../parity/oracle/motion.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v\n%s", err, stderr.String())
	}
	var answers []json.RawMessage
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 64<<20)
	for sc.Scan() {
		answers = append(answers, append(json.RawMessage(nil), sc.Bytes()...))
	}
	if len(answers) != len(cases) {
		t.Fatalf("oracle answered %d of %d", len(answers), len(cases))
	}
	return answers
}

// m15IDs are ids as the renderer may be handed them: dotted capitals, Chinese, emoji.
var m15IDs = []string{"a", "İstanbul", "代理-甲", "🦊fox", "b2", "Ωmega", "z", "e\u0301", "👩‍💻", "x-y", "中", "q"}

func m15Pick[T any](r *rand.Rand, xs []T) T { return xs[r.IntN(len(xs))] }

func m15Num(x any) float64 {
	if f, ok := x.(float64); ok {
		return f
	}
	return 0
}

func TestM15PathOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(15, 1))
	var cases []oracleCase
	type want struct {
		dir         M15Dir
		v           float64
		focus, full bool
		was         string
	}
	var in []want
	for i := 0; i < 3000; i++ {
		dir := m15Pick(r, []M15Dir{M15Agents, M15Items})
		v := -2.5 + r.Float64()*6
		if i%5 == 0 {
			v = m15Pick(r, []float64{-2, -1, -0.55, -0.35, 0, 0.5, 0.6, 1, 1.5, 2, 2.02, 2.4, 2.85, 3, -1.05, -0.05, 0.85, 0.4})
		}
		w := want{dir, v, r.IntN(2) == 0, r.IntN(4) == 0, m15Pick(r, []string{"", "", "agent", "item"})}
		in = append(in, w)
		cases = append(cases, oracleCase{"path", map[string]any{"dir": string(dir), "v": v, "isFocus": w.focus, "full": w.full, "was": w.was}})
	}
	answers := m15AskOracle(t, cases)
	for i, w := range in {
		var a map[string]any
		if err := json.Unmarshal(answers[i], &a); err != nil {
			t.Fatal(err)
		}
		d := M15Derive(w.dir, w.v)
		ac := M15AgentClickAt(w.dir, w.v, w.focus)
		ic := M15ItemClickAt(w.dir, w.v)
		got := map[string]any{
			"derive":   map[string]any{"z": d.Z, "P": d.P, "I": d.I},
			"nearest":  M15NearestStop(w.dir, w.v),
			"bar":      M15BarStop(w.dir, w.v),
			"side":     string(M15BarSide(w.dir, w.v)),
			"newAt":    M15NewAtStop(w.dir, w.v, w.full),
			"out":      M15StepOut(w.dir, w.v),
			"settle":   M15Settle(w.dir, w.v),
			"clamp":    M15ClampTo(w.dir, w.v),
			"pops":     M15PopsCard(w.dir, w.v, w.full),
			"agent":    map[string]any{"kind": ac.Kind, "v": ac.V},
			"item":     map[string]any{"kind": ic.Kind, "dir": string(ic.Dir), "v": ic.V},
			"fullKind": M15FullKind(w.dir, w.v, w.was),
		}
		var g map[string]any
		b, _ := json.Marshal(got)
		_ = json.Unmarshal(b, &g)
		if err := same(a, g, fmt.Sprintf("path[%d] %s %v", i, w.dir, w.v)); err != nil {
			t.Fatal(err)
		}
	}
}

func TestM15MotionOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(15, 2))
	var cases []oracleCase
	type run struct {
		start  M15Target
		leave  string
		amount float64
		frames []map[string]any
	}
	var runs []run
	for i := 0; i < 400; i++ {
		dir := m15Pick(r, []M15Dir{M15Agents, M15Items})
		lo, hi := M15Range(dir)
		start := M15Target{dir, m15Pick(r, M15Stops(dir)), 0}
		ru := run{start: start}
		if r.IntN(4) == 0 {
			ru.leave, ru.amount = m15Pick(r, m15IDs), r.Float64()
		}
		target := start
		now := 1000 + r.Float64()*1000
		for f := 0; f < 20+r.IntN(100); f++ {
			now += 1 + r.Float64()*80
			if r.IntN(12) == 0 {
				target.V = m15Pick(r, M15Stops(target.Dir))
				if r.IntN(3) == 0 {
					target.V = lo + r.Float64()*(hi-lo)
				}
			}
			if r.IntN(30) == 0 {
				target.Dir = m15Pick(r, []M15Dir{M15Agents, M15Items})
				target.V = m15Pick(r, M15Stops(target.Dir))
			}
			if r.IntN(40) == 0 {
				target.Jump++
			}
			fr := map[string]any{"now": now, "target": map[string]any{"dir": string(target.Dir), "v": target.V, "jump": target.Jump}, "reduced": r.IntN(25) == 0}
			if r.IntN(10) == 0 {
				if r.IntN(3) == 0 {
					fr["hover"] = nil
				} else {
					fr["hover"] = m15Pick(r, m15IDs[:4])
				}
			}
			ru.frames = append(ru.frames, fr)
		}
		runs = append(runs, ru)
		cases = append(cases, oracleCase{"motion", map[string]any{
			"start": map[string]any{"dir": string(start.Dir), "v": start.V, "jump": 0, "leaving": ru.leave, "amount": ru.amount}, "frames": ru.frames}})
	}
	answers := m15AskOracle(t, cases)
	for i, ru := range runs {
		var want []map[string]any
		if err := json.Unmarshal(answers[i], &want); err != nil {
			t.Fatal(err)
		}
		m := M15NewMotion(ru.start)
		m.Leaving, m.Amount = ru.leave, ru.amount
		for f, fr := range ru.frames {
			tg := fr["target"].(map[string]any)
			target := M15Target{M15Dir(tg["dir"].(string)), tg["v"].(float64), tg["jump"].(int)}
			if h, ok := fr["hover"]; ok {
				id, _ := h.(string)
				m.SetHover(id)
			}
			ghost := m.Step(fr["now"].(float64), target, fr["reduced"].(bool))
			moving := m.Moving(target)
			got := map[string]any{"dir": string(m.Dir), "v": m.V, "leaving": m.Leaving, "amount": m.Amount, "hid": m.Hover.ID,
				"amt": m.Hover.Amt, "htarget": m.Hover.Target, "next": m.Hover.Next, "ghost": ghost, "moving": moving}
			var g map[string]any
			b, _ := json.Marshal(got)
			_ = json.Unmarshal(b, &g)
			if err := same(want[f], g, fmt.Sprintf("motion[%d] frame %d", i, f)); err != nil {
				t.Fatal(err)
			}
		}
	}
}

var m15NumRe = regexp.MustCompile(`-?\d+(?:\.\d+)?`)

// m15Nums are the numbers in a CSS transform, in order.
func m15Nums(s string) []float64 {
	var out []float64
	for _, m := range m15NumRe.FindAllString(s, -1) {
		f, _ := strconv.ParseFloat(m, 64)
		out = append(out, f)
	}
	return out
}

// m15Near checks a transform's numbers against the port's at the precision each was written (tol per number).
func m15Near(t *testing.T, where, css string, got []float64, tol []float64) {
	t.Helper()
	want := m15Nums(css)
	if len(want) != len(got) {
		t.Fatalf("%s: %q has %d numbers, port %d (%v)", where, css, len(want), len(got), got)
	}
	for i := range want {
		if math.Abs(want[i]-got[i]) > tol[i]+1e-9 {
			t.Fatalf("%s: %q, port %v (number %d off by %g)", where, css, got, i, math.Abs(want[i]-got[i]))
		}
	}
}

func m15Opacity(t *testing.T, where string, want any, got float64) {
	t.Helper()
	if w := m15Num(want); math.Abs(w-got) > 0.0005+1e-9 {
		t.Fatalf("%s opacity: %v, port %v", where, w, got)
	}
}

func TestM15PaintOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(15, 3))
	type paintCase struct {
		m  M15Model
		st M15FrameState
	}
	var in []paintCase
	var cases []oracleCase
	const px, k4, deg, o3 = 0.05, 0.00005, 0.005, 0.0005
	for i := 0; i < 2500; i++ {
		n := r.IntN(10)
		ids := r.Perm(len(m15IDs))
		var agents []Agent
		var tsAgents []map[string]any
		for j := 0; j < n; j++ {
			a := Agent{ID: m15IDs[ids[j]], Orch: r.IntN(4) == 0}
			agents = append(agents, a)
			tsAgents = append(tsAgents, map[string]any{"id": a.ID, "name": a.ID, "preset": "claude", "orch": a.Orch, "waiting": false})
		}
		var ties []Tie
		var tsTies []map[string]any
		for j := 1; j < n; j++ {
			if r.IntN(3) == 0 {
				tie := Tie{agents[r.IntN(j)].ID, agents[j].ID}
				ties = append(ties, tie)
				tsTies = append(tsTies, map[string]any{"key": fmt.Sprint(j), "a": tie.A, "b": tie.B})
			}
		}
		var items []Item
		var tsItems []map[string]any
		for j := 0; j < r.IntN(8); j++ {
			var owners []string
			for _, a := range agents {
				if r.IntN(3) == 0 {
					owners = append(owners, a.ID)
				}
			}
			it := Item{ID: fmt.Sprintf("it%d", j), Owners: owners}
			items = append(items, it)
			if owners == nil {
				owners = []string{}
			}
			tsItems = append(tsItems, map[string]any{"id": it.ID, "kind": "browser", "owners": owners})
		}
		ws := make([]string, 1+r.IntN(12))
		for j := range ws {
			ws[j] = fmt.Sprintf("w%d·%s", j, m15Pick(r, m15IDs))
		}
		m := M15Model{Agents: agents, Items: items, Ties: ties, Workspaces: ws, OtherMachines: r.IntN(5), Active: m15Pick(r, ws), CrewCols: m15Pick(r, []int{0, 3, 4, 5})}
		dir := m15Pick(r, []M15Dir{M15Agents, M15Items})
		// Up to the card: past it the faces go where the full view draws them (full-poses.ts), not ported.
		hi := 2.0
		if dir == M15Items {
			hi = 0.95
		}
		sv := -2 + r.Float64()*(hi+2)
		if i%4 == 0 {
			sv = m15Pick(r, M15Stops(dir))
			sv = math.Min(sv, hi)
		}
		st := M15FrameState{Dir: dir, SV: sv, W: 760 + float64(r.IntN(1200)), H: 480 + float64(r.IntN(700))}
		if n > 0 && r.IntN(4) != 0 {
			st.Focus = agents[r.IntN(n)].ID
		}
		if n > 1 && r.IntN(3) == 0 {
			st.Leaving, st.LeavingAmt = agents[r.IntN(n)].ID, r.Float64()
		}
		in = append(in, paintCase{m, st})
		model := map[string]any{"agents": tsAgents, "items": tsItems, "links": []any{}, "ties": tsTies, "workspaces": ws, "otherMachines": m.OtherMachines, "active": m.Active, "newest": nil}
		if tsAgents == nil {
			model["agents"] = []any{}
		}
		if tsItems == nil {
			model["items"] = []any{}
		}
		if tsTies == nil {
			model["ties"] = []any{}
		}
		if m.CrewCols > 0 {
			model["crewCols"] = m.CrewCols
		}
		var focus, leaving any
		if st.Focus != "" {
			focus = st.Focus
		}
		if st.Leaving != "" {
			leaving = st.Leaving
		}
		cases = append(cases, oracleCase{"paint", map[string]any{"model": model, "st": map[string]any{
			"dir": string(dir), "sv": sv, "focus": focus, "leaving": leaving, "leavingAmt": st.LeavingAmt, "focusItem": nil, "w": st.W, "h": st.H}}})
	}
	answers := m15AskOracle(t, cases)
	type el struct {
		T string `json:"t"`
		O any    `json:"o"`
	}
	for i, c := range in {
		var a struct {
			Scene, Device, Devices, LocalAgents, Wash el
			Faces                                     map[string]struct{ Node, Av, Card el }
		}
		if err := json.Unmarshal(answers[i], &a); err != nil {
			t.Fatal(err)
		}
		where := fmt.Sprintf("paint[%d] %s sv=%.4f", i, c.st.Dir, c.st.SV)
		g := M15PaintDesk(c.m, M15LayoutOf(c.m), c.st)
		m15Near(t, where+" scene", a.Scene.T, []float64{g.Scene.Ox, g.Scene.Oy, g.Scene.S}, []float64{px, px, k4})
		m15Near(t, where+" device", a.Device.T, []float64{g.Device.Ox, g.Device.Oy, g.Device.S}, []float64{px, px, k4})
		m15Opacity(t, where+" device", a.Device.O, g.Device.O)
		m15Near(t, where+" devices", a.Devices.T, []float64{g.Devices.Ox, g.Devices.Oy, g.Devices.S}, []float64{px, px, k4})
		m15Opacity(t, where+" devices", a.Devices.O, g.Devices.O)
		m15Opacity(t, where+" agents only", a.LocalAgents.O, g.AgentsOnly)
		m15Near(t, where+" wash", a.Wash.T, []float64{0, g.Wash.Y, g.Wash.SX, g.Wash.SY}, []float64{0, px, k4, k4})
		m15Opacity(t, where+" wash", a.Wash.O, g.Wash.O)
		for id, f := range a.Faces {
			gf := g.Faces[id]
			m15Near(t, where+" node "+id, f.Node.T, []float64{gf.X, gf.Y}, []float64{px, px})
			m15Opacity(t, where+" node "+id, f.Node.O, gf.O)
			m15Near(t, where+" av "+id, f.Av.T, []float64{gf.R, gf.S}, []float64{deg, k4})
			m15Opacity(t, where+" av "+id, f.Av.O, gf.AvO)
			m15Near(t, where+" card "+id, f.Card.T, []float64{gf.CardKX, gf.CardKY}, []float64{k4, k4})
			m15Opacity(t, where+" card "+id, f.Card.O, gf.CardO)
		}
	}
}
