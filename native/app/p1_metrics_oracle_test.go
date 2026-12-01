package app

import (
	"bufio"
	"encoding/json"
	"math"
	"math/rand"
	"os"
	"os/exec"
	"reflect"
	"slices"
	"strconv"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// p1-metrics.mjs (event-log.ts) against p1_metrics_logic.go: latencyRows,
// formatDuration, the metric tally and METRIC_ORDER, on random cases.
func TestP1MetricsOracle(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("no node")
	}
	cmd := exec.Command("node", "../parity/oracle/p1-metrics.mjs")
	cmd.Stderr = os.Stderr
	in, _ := cmd.StdinPipe()
	outPipe, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	// Closing stdin ends the oracle, so a failure part-way does not leave Wait hanging.
	defer func() { in.Close(); cmd.Wait() }()
	out := bufio.NewReader(outPipe)
	var types []string
	for k := range eventMetas {
		types = append(types, k)
	}
	slices.Sort(types)
	types = append(types, "x.y", "turn.Completed", "a.b.c", "zeta", "Terminal.booted", "ü.event", "10.thing", "9.thing")
	special := []string{"NaN", "Infinity", "-Infinity"}
	r := rand.New(rand.NewSource(17))
	durOf := func() any {
		switch r.Intn(12) {
		case 0:
			return special[r.Intn(3)]
		case 1:
			return -r.Float64() * 100
		case 2:
			return nil
		case 3:
			return float64(r.Intn(4) * 500) // ties
		case 4:
			return float64(r.Intn(200_000)) + []float64{0, .5, .45, .05, .95}[r.Intn(5)]
		}
		return r.ExpFloat64() * []float64{300, 4000, 70_000, 900_000}[r.Intn(4)]
	}
	num := func(v any) (float64, bool) {
		switch x := v.(type) {
		case float64:
			return x, true
		case string:
			f, _ := strconv.ParseFloat(map[string]string{"NaN": "NaN", "Infinity": "+Inf", "-Infinity": "-Inf"}[x], 64)
			return f, true
		}
		return 0, false
	}
	const cases = 3000
	for i := 0; i < cases; i++ {
		type ev struct {
			Type       string `json:"type"`
			DurationMs any    `json:"durationMs,omitempty"`
		}
		evs := []ev{}
		var goEvents []source.MetricEvent
		for n := r.Intn(25); n > 0; n-- {
			e := ev{Type: types[r.Intn(len(types))], DurationMs: durOf()}
			evs = append(evs, e)
			me := source.MetricEvent{Type: e.Type}
			if f, ok := num(e.DurationMs); ok {
				me.DurationMS = &f
			}
			goEvents = append(goEvents, me)
		}
		ms := []any{}
		for n := r.Intn(8); n > 0; n-- {
			ms = append(ms, durOf())
		}
		ms = slices.DeleteFunc(ms, func(v any) bool { return v == nil })
		line, _ := json.Marshal(map[string]any{"events": evs, "ms": ms})
		in.Write(append(line, '\n'))
		raw, err := out.ReadBytes('\n')
		if err != nil {
			t.Fatal(err)
		}
		var want struct {
			Rows []struct {
				Type, Label string
				Stats       struct {
					Count              int
					P50, P95, P98, Max float64
				}
			}
			Durations []string
			Counts    map[string]int
			Order     []struct{ Key, Label string }
		}
		if err := json.Unmarshal(raw, &want); err != nil {
			t.Fatal(err)
		}
		got := p1LatencyRows(goEvents)
		if len(got) != len(want.Rows) {
			t.Fatalf("case %d: %d rows, want %d (%s)", i, len(got), len(want.Rows), line)
		}
		for j, w := range want.Rows {
			g := got[j]
			close := func(a, b float64) bool { return math.Abs(a-b) <= 1e-9*math.Max(1, math.Abs(b)) }
			if g.Type != w.Type || g.Label != w.Label || g.Stats.Count != w.Stats.Count ||
				!close(g.Stats.P50, w.Stats.P50) || !close(g.Stats.P95, w.Stats.P95) || !close(g.Stats.P98, w.Stats.P98) || !close(g.Stats.Max, w.Stats.Max) {
				t.Fatalf("case %d row %d: %+v, want %+v (%s)", i, j, g, w, line)
			}
		}
		for j, m := range ms {
			f, _ := num(m)
			if g := p1FormatDuration(f); g != want.Durations[j] {
				t.Fatalf("case %d: formatDuration(%v) = %q, want %q", i, m, g, want.Durations[j])
			}
		}
		if c := p1MetricCounts(goEvents); !(len(c) == 0 && len(want.Counts) == 0) && !reflect.DeepEqual(c, want.Counts) {
			t.Fatalf("case %d: counts %v, want %v", i, c, want.Counts)
		}
		if i == 0 && !reflect.DeepEqual(want.Order, []struct{ Key, Label string }(p1MetricOrder)) {
			t.Fatalf("METRIC_ORDER %v, want %v", p1MetricOrder, want.Order)
		}
	}
	t.Logf("%d cases agree", cases)
}
