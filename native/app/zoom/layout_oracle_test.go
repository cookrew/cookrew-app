package zoom

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"os/exec"
	"testing"
)

// The renderer's zoom-layout.ts is the reference: every case below is asked
// of it (parity/oracle/layout.mjs) and of this port, and the answers must be
// equal to 1e-9. Skipped where node is missing.

type oracleCase struct {
	Fn   string         `json:"fn"`
	Args map[string]any `json:"args"`
}

func askOracle(t *testing.T, cases []oracleCase) []json.RawMessage {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../../parity/oracle/layout.mjs")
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

// same compares two JSON-shaped values, numbers to 1e-9.
func same(a, b any, path string) error {
	switch x := a.(type) {
	case float64:
		y, ok := b.(float64)
		if !ok || math.Abs(x-y) > 1e-9*math.Max(1, math.Abs(x)) {
			return fmt.Errorf("%s: %v ≠ %v", path, a, b)
		}
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return fmt.Errorf("%s: %v ≠ %v", path, a, b)
		}
		for k := range x {
			if err := same(x[k], y[k], path+"."+k); err != nil {
				return err
			}
		}
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return fmt.Errorf("%s: %v ≠ %v", path, a, b)
		}
		for i := range x {
			if err := same(x[i], y[i], fmt.Sprintf("%s[%d]", path, i)); err != nil {
				return err
			}
		}
	default:
		if a != b {
			return fmt.Errorf("%s: %v ≠ %v", path, a, b)
		}
	}
	return nil
}

func generic(v any) any {
	b, _ := json.Marshal(v)
	var g any
	json.Unmarshal(b, &g)
	return g
}

func pos(p Pos) map[string]any { return map[string]any{"x": p.X, "y": p.Y} }
func box(b Box) map[string]any { return map[string]any{"w": b.W, "h": b.H, "cy": b.CY} }
func posMap(m map[string]Pos) map[string]any {
	out := map[string]any{}
	for k, p := range m {
		out[k] = pos(p)
	}
	return out
}

// goAnswer is this port's answer in the oracle's shape.
func goAnswer(c oracleCase) any {
	// As the oracle reads them: through JSON, so every number is a float64.
	a := generic(c.Args).(map[string]any)
	agentsOf := func(v any) []Agent {
		var out []Agent
		for _, x := range v.([]any) {
			m := x.(map[string]any)
			out = append(out, Agent{ID: m["id"].(string), Orch: m["orch"].(bool)})
		}
		return out
	}
	num := func(k string) float64 { f, _ := a[k].(float64); return f }
	switch c.Fn {
	case "crewOf":
		var ties []Tie
		for _, x := range a["ties"].([]any) {
			m := x.(map[string]any)
			ties = append(ties, Tie{m["a"].(string), m["b"].(string)})
		}
		agents := agentsOf(a["agents"])
		cols := int(num("cols"))
		r := CrewOf(agents, a["narrow"].(bool), cols, ties)
		if cols == 0 {
			cols = DefaultCrewCols(a["narrow"].(bool))
		}
		var rows []any
		for _, row := range CrewRows(agents, ties, cols) {
			slots := []any{}
			for _, s := range row.Slots {
				if s == nil {
					slots = append(slots, nil)
				} else {
					slots = append(slots, s.ID)
				}
			}
			rows = append(rows, map[string]any{"width": float64(row.Width), "slots": slots})
		}
		return map[string]any{"at": posMap(r.At), "next": pos(r.Next), "box": box(r.Box), "rows": rows}
	case "thumbsOf":
		var items []Item
		for _, x := range a["items"].([]any) {
			m := x.(map[string]any)
			it := Item{ID: m["id"].(string)}
			for _, o := range m["owners"].([]any) {
				it.Owners = append(it.Owners, o.(string))
			}
			items = append(items, it)
		}
		r := ThumbsOf(items, agentsOf(a["agents"]), a["narrow"].(bool))
		order := []any{}
		for _, id := range r.Order {
			order = append(order, id)
		}
		shelf := []any{}
		for _, id := range r.Shelf.Order {
			shelf = append(shelf, id)
		}
		return map[string]any{"order": order, "at": posMap(r.At), "rowH": r.RowH, "shelfY": r.ShelfY, "box": box(r.Box),
			"shelf": map[string]any{"order": shelf, "left": r.Shelf.Left, "span": r.Shelf.Span, "y": r.Shelf.Y}}
	case "shelfRow":
		s := a["shelf"].(map[string]any)
		sh := Shelf{Left: s["left"].(float64), Span: s["span"].(float64), Y: s["y"].(float64)}
		for _, id := range s["order"].([]any) {
			sh.Order = append(sh.Order, id.(string))
		}
		r := ShelfRowOf(sh, num("scroll"), num("k"))
		return map[string]any{"x": generic(r.X), "o": generic(r.O), "seal": r.Seal, "per": float64(r.Per), "max": float64(r.Max)}
	case "deviceOf":
		var ids []string
		for _, x := range a["ids"].([]any) {
			ids = append(ids, x.(string))
		}
		d := DeviceOf(ids, a["narrow"].(bool), num("aspect"), int(num("picked")), num("size"), int(num("fitCols")))
		return map[string]any{"at": posMap(d.At), "box": box(d.Box), "screen": box(d.Screen), "titleBottom": d.TitleBottom, "dx": d.DX,
			"gridTop": d.GridTop, "gridH": d.GridH, "rowH": d.RowH, "left": d.Left, "tile": map[string]any{"top": d.TileTop, "h": d.TileH}, "face": d.Face, "fill": d.Fill}
	case "gridColsFor":
		return float64(GridColsFor(num("w"), a["narrow"].(bool), num("size")))
	case "screenCols":
		return float64(ScreenCols(int(num("count")), num("aspect")))
	case "machinesAt":
		f := a["frame"].(map[string]any)
		m := MachinesAt(int(num("count")), f["w"].(float64), f["h"].(float64), a["narrow"].(bool))
		at := []any{}
		for _, p := range m.At {
			at = append(at, pos(p))
		}
		return map[string]any{"at": at, "rows": float64(m.Rows), "perRow": float64(m.Per), "box": map[string]any{"w": m.Box.W, "h": m.Box.H, "cy": m.Box.CY, "cx": m.CX}}
	case "tileOf":
		top, h := TileOf(a["narrow"].(bool), int(num("cols")))
		return map[string]any{"top": top, "h": h}
	}
	panic(c.Fn)
}

func randomCases(n int) []oracleCase {
	r := rand.New(rand.NewPCG(7, 11))
	var cases []oracleCase
	for i := 0; i < n; i++ {
		count := r.IntN(14)
		var agents []any
		for j := 0; j < count; j++ {
			agents = append(agents, map[string]any{"id": fmt.Sprintf("a%d", j), "orch": r.IntN(5) == 0})
		}
		if agents == nil {
			agents = []any{}
		}
		ties := []any{}
		for j := 0; j < r.IntN(count*2+1); j++ {
			ties = append(ties, map[string]any{"a": fmt.Sprintf("a%d", r.IntN(count+1)), "b": fmt.Sprintf("a%d", r.IntN(count+1))})
		}
		narrow := r.IntN(3) == 0
		cols := 0
		if r.IntN(2) == 0 {
			cols = 2 + r.IntN(4)
		}
		cases = append(cases, oracleCase{"crewOf", map[string]any{"agents": agents, "ties": ties, "narrow": narrow, "cols": cols}})

		items := []any{}
		for j := 0; j < r.IntN(9); j++ {
			owners := []any{}
			for k := 0; k < r.IntN(3) && count > 0; k++ {
				owners = append(owners, fmt.Sprintf("a%d", r.IntN(count)))
			}
			items = append(items, map[string]any{"id": fmt.Sprintf("i%d", j), "owners": owners})
		}
		cases = append(cases, oracleCase{"thumbsOf", map[string]any{"items": items, "agents": agents, "narrow": narrow}})
		order := []any{}
		for j := 0; j < count; j++ {
			order = append(order, fmt.Sprintf("a%d", j))
		}
		cases = append(cases, oracleCase{"shelfRow", map[string]any{"shelf": map[string]any{"order": order, "left": -314.0, "span": 628.0, "y": -140.0}, "scroll": float64(r.IntN(5)), "k": 0.5 + r.Float64()}})

		ids := []any{}
		for j := 0; j < 1+r.IntN(9); j++ {
			ids = append(ids, fmt.Sprintf("w%d", j))
		}
		picked, fit := 0, 0
		if r.IntN(2) == 0 {
			picked = 1 + r.IntN(4)
		}
		if r.IntN(2) == 0 {
			fit = 1 + r.IntN(5)
		}
		cases = append(cases, oracleCase{"deviceOf", map[string]any{"ids": ids, "narrow": narrow, "aspect": 0.6 + r.Float64()*2, "picked": picked, "size": []float64{1, 1.15, 1.3}[r.IntN(3)], "fitCols": fit}})
		cases = append(cases, oracleCase{"gridColsFor", map[string]any{"w": 300 + r.Float64()*2500, "narrow": narrow, "size": []float64{1, 1.15, 1.3}[r.IntN(3)]}})
		cases = append(cases, oracleCase{"screenCols", map[string]any{"count": float64(r.IntN(10)), "aspect": 0.6 + r.Float64()*2}})
		cases = append(cases, oracleCase{"machinesAt", map[string]any{"count": float64(r.IntN(7)), "frame": map[string]any{"w": 628.0, "h": 300 + r.Float64()*200}, "narrow": narrow}})
		cases = append(cases, oracleCase{"tileOf", map[string]any{"narrow": narrow, "cols": float64(1 + r.IntN(6))}})
	}
	return cases
}

func TestLayoutMatchesRenderer(t *testing.T) {
	cases := randomCases(400)
	answers := askOracle(t, cases)
	bad := 0
	for i, c := range cases {
		var want any
		json.Unmarshal(answers[i], &want)
		if err := same(generic(goAnswer(c)), want, c.Fn); err != nil {
			bad++
			if bad <= 8 {
				args, _ := json.Marshal(c.Args)
				t.Errorf("case %d %s(%s): %v", i, c.Fn, args, err)
			}
		}
	}
	t.Logf("%d cases, %d differ", len(cases), bad)
}
