package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"testing"
)

// oracleRun feeds cases to a parity/oracle script, a line each, and returns its lines.
func oracleRun(t *testing.T, script string, cases []map[string]any) [][]byte {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/"+script)
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v\n%s", err, stderr.String())
	}
	var lines [][]byte
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<24)
	for sc.Scan() {
		lines = append(lines, append([]byte(nil), sc.Bytes()...))
	}
	if len(lines) != len(cases) {
		t.Fatalf("oracle answered %d of %d", len(lines), len(cases))
	}
	return lines
}

// sameJSON compares what Go built with what the oracle wrote, as JSON values.
func sameTuningJSON(got any, want []byte) (bool, string) {
	gb, _ := json.Marshal(got)
	var g, w any
	json.Unmarshal(gb, &g)
	json.Unmarshal(want, &w)
	return reflect.DeepEqual(g, w), string(gb)
}

func ns(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func orEmpty[T any](xs []T) []T {
	if xs == nil {
		return []T{}
	}
	return xs
}

func TestTuningMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(10, 10))
	pick := func(xs ...any) any { return xs[r.IntN(len(xs))] }
	some := func(pool []any, most int) []any {
		out := []any{}
		for i := r.IntN(most + 1); i > 0; i-- {
			out = append(out, pool[r.IntN(len(pool))])
		}
		return out
	}
	models := []any{nil, "", "claude-opus-5-5", "opusplan", "claude-sonnet-4-6[1m]", "<synthetic>", "gpt-6-astra", "qwen3.8-27b-q8", "claude-fable-5-2", "fable", "Haiku"}
	efforts := []any{nil, "", "low", "max", "xhigh", "minimal", "high"}
	routes := []any{"direct", "group/auto", "group/smart", "claude/claude-opus-5-5", "claude/claude-opus-5-1", "claude/claude-opus-4-8-20251101", "claude/claude-sonnet-5", "claude/claude-sonnet-4-10",
		"auto/gpt-6.1-sol", "auto/gpt-5", "openai/gpt-5", "deepseek/v4", "bad id", "x/", "claude/claude-haiku-5-5", "qwen-local/qwen3.8-27b-q8"}
	values := []any{"direct:opus", "direct:alma:openai:gpt-5", "direct:nope", "claude/claude-opus-5-5", "opus", "x/", "group/", "group/auto", "direct", "", "a/b/c", "sonnet"}
	knobs := []any{"model", "effort", "route"}
	var cases []map[string]any
	for i := 0; i < 2000; i++ {
		c := map[string]any{"phase": pick("idle", "thinking", "waiting", "replied"), "remote": r.IntN(5) == 0, "allowed": r.IntN(4) > 0, "routeDial": r.IntN(2) == 0,
			"routeChoices": some(routes, 12), "query": pick("", "", "opus", "claude 5", "  ", "GPT", "direct"), "all": r.IntN(4) == 0,
			"keep": []any{pick(nil, "", "claude/claude-opus-4-8-20251101", "auto/gpt-5"), pick(nil, "direct:haiku")}, "values": some(values, 5)}
		if r.IntN(8) > 0 {
			st := map[string]any{"harness": pick(nil, "claude", "claude", "codex", "pi", "devin"), "knobs": some(knobs, 3), "records": some(knobs, 3),
				"caveat": pick(nil, "restarts the agent"), "asks": []any{}}
			if r.IntN(5) > 0 {
				tu := map[string]any{"model": pick(models...), "effort": pick(efforts...), "at": pick(nil, 100.0, 200.0, 300.0)}
				st["tuning"] = tu
			} else {
				st["tuning"] = nil
			}
			var asks []any
			for j := r.IntN(4); j > 0; j-- {
				k := pick(knobs...)
				asks = append(asks, map[string]any{"knob": k, "value": pick("opus", "sonnet", "max", "low", "claude/claude-opus-5-5", "direct:fable", "qwen-local/qwen3.8-27b-q8", "direct"), "at": pick(50.0, 150.0, 250.0, 400.0)})
			}
			if asks != nil {
				st["asks"] = asks
			}
			if r.IntN(2) == 0 {
				ch := map[string]any{}
				if r.IntN(2) == 0 {
					ch["model"] = some([]any{"qwen-local/qwen3.8-27b-q8", "opus", "gpt-6-astra", "claude-opus-5-5"}, 3)
				}
				if r.IntN(2) == 0 {
					ch["route"] = some(routes, 6)
				}
				if r.IntN(3) == 0 {
					ch["effort"] = []any{"minimal", "low", "high"}
				}
				st["choices"] = ch
			}
			c["state"] = st
		} else {
			c["state"] = nil
		}
		if r.IntN(5) > 0 {
			rt := map[string]any{"route": pick(routes[:8]...), "effective": pick(nil, "direct", "group/smart"), "appliesOn": pick("now", "restart", "new-thread"),
				"offline": r.IntN(6) == 0, "note": pick(nil, "", "codex needs a thinking model"), "gateway": pick("online", "offline", "absent"), "routable": pick(true, true, false)}
			if r.IntN(2) == 0 {
				rt["live"] = map[string]any{"terminalId": "t", "seq": 1, "at": 1.0, "tries": 1, "status": nil, "ttftMs": nil,
					"asked": pick(nil, "group/auto"), "group": pick(nil, "", "group/smart"), "model": pick(nil, "", "gpt-5"),
					"rule": pick(nil, map[string]any{"id": "long-context", "when": []any{"tokens ≥ 1000"}})}
			} else {
				rt["live"] = nil
			}
			if r.IntN(2) == 0 {
				rt["turn"] = map[string]any{"model": pick(nil, "", "claude-opus-5-5"), "inputTokens": pick(nil, 999.0, 1800.0, 12345.0), "outputTokens": pick(nil, 0.0, 312.0, 1000.0),
					"cost": pick(nil, 0.0042, 0.25, 1.0), "priced": r.IntN(3) > 0, "at": nil}
			} else {
				rt["turn"] = nil
			}
			c["route"] = rt
		} else {
			c["route"] = nil
		}
		cases = append(cases, c)
	}
	lines := oracleRun(t, "tuning.mjs", cases)
	bad := 0
	for i, c := range cases {
		raw, _ := json.Marshal(c)
		var in struct {
			State        *AgentTuningState `json:"state"`
			Phase        string            `json:"phase"`
			Remote       bool              `json:"remote"`
			Allowed      bool              `json:"allowed"`
			RouteDial    bool              `json:"routeDial"`
			Route        *CardRouteState   `json:"route"`
			RouteChoices []string          `json:"routeChoices"`
			Query        string            `json:"query"`
			All          bool              `json:"all"`
			Keep         []*string         `json:"keep"`
			Values       []string          `json:"values"`
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			t.Fatal(err)
		}
		got := tuningCase(in.State, in.Phase, in.Remote, in.Allowed, in.RouteDial, in.Route, in.RouteChoices, in.Query, in.All, in.Keep, in.Values)
		if ok, g := sameTuningJSON(got, lines[i]); !ok {
			if bad++; bad <= 5 {
				t.Errorf("case %d %s\n go   %s\n node %s", i, raw, g, lines[i])
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d differ", bad, len(cases))
	}
}

func tuningCase(st *AgentTuningState, phase string, remote, allowed, routeDial bool, route *CardRouteState, routeChoices []string, query string, all bool, keep []*string, values []string) map[string]any {
	var tu *AgentTuning
	if st != nil {
		tu = st.Tuning
	}
	rail := tuneRailView(st, phase, remote)
	var railOut any
	var dials []TuneDial
	if rail != nil {
		dials = rail.Dials
		var ds []any
		for _, d := range rail.Dials {
			var rows []any
			for _, row := range d.Rows {
				rows = append(rows, []any{row.Value, row.State})
			}
			ds = append(ds, []any{d.Knob, d.Label, d.Title, ns(d.Reading), ns(d.Current), orEmpty(rows), ns(d.Asked), ns(d.Outcome), ns(d.Note), chipText(d)})
		}
		railOut = []any{ns(rail.Caveat), ns(rail.Locked), orEmpty(ds)}
	}
	rows := modelRows(routeChoices, modelAliases)
	var rowsOut []any
	for _, row := range rows {
		rowsOut = append(rowsOut, []any{row.Value, row.Label, row.Section})
	}
	var ks []string
	for _, k := range keep {
		ks = append(ks, sv(k))
	}
	vis, hidden := visibleModelRows(rows, query, all, ks)
	var visOut []string
	for _, row := range vis {
		visOut = append(visOut, row.Value)
	}
	var routeID *string
	if route != nil {
		routeID = &route.Route
	}
	current := currentModelValue(routeID, tu)
	m, e := tuningWords(tu)
	var chips []any
	for _, v := range values {
		var p any
		if mp := parseModelPick(v, modelAliases); mp != nil {
			p = []any{mp.Route, mp.Alias}
		}
		chips = append(chips, []any{modelChipText(v), p, shortRoute(v)})
	}
	var asks []TuneAsk
	if st != nil {
		asks = st.Asks
	}
	var askOut any
	if a := modelAskState(asks, current, tu); a != nil {
		askOut = []any{a.Asked, a.Outcome}
	}
	lines := routeDialLines(route)
	var flag any
	if lines.Flag != "" {
		flag = lines.Flag
	}
	var rc []string
	have := false
	if st != nil {
		rc, have = st.Choices["route"]
		have = have && rc != nil
	}
	var inputOut any
	if in := routeDialInput(allowed, rc, have, route); in != nil {
		inputOut = []any{orEmpty(in.Choices), ns(in.NotRoutable)}
	}
	sm, se := tuneSummary(dials, routeDial, routeID)
	return map[string]any{
		"rail":    railOut,
		"tag":     []any{tuningTag(tu), tuningTitle(tu), ns(m), ns(e)},
		"rows":    orEmpty(rowsOut),
		"vis":     []any{orEmpty(visOut), hidden},
		"current": ns(current),
		"chips":   orEmpty(chips),
		"ask":     askOut,
		"lines":   []any{lines.Value, ns(lines.Turn), ns(lines.Note), flag},
		"input":   inputOut,
		"sum":     []any{sm, ns(se)},
	}
}
