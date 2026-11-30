package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"testing"
)

func randRoute(r *rand.Rand) map[string]any {
	pick := func(xs ...any) any { return xs[r.IntN(len(xs))] }
	num := func() any {
		return pick(nil, 0.0, 1.0, 12.5, 49.95, 90.0, 99.4, 100.0, 1234.5, float64(r.IntN(5000000)), 0.25, 0.05, 1500.0, 2.5e9)
	}
	str := func(xs ...string) any {
		if r.IntN(3) == 0 {
			return nil
		}
		return xs[r.IntN(len(xs))]
	}
	models := []any{}
	for i := r.IntN(5); i > 0; i-- {
		models = append(models, map[string]any{"id": pick("group/auto", "claude-sonnet", "deepseek/v4", "openai/gpt-6", "local/qwen"), "displayName": "x", "ownedBy": "o", "group": r.IntN(2) == 0,
			"reasoning": r.IntN(2) == 0, "levels": []any{}, "contextWindow": pick(nil, 200000.0, 128000.0)})
	}
	windows := []any{}
	for i := r.IntN(3); i > 0; i-- {
		w := map[string]any{"name": pick("5h", "week", "month"), "used": num(), "limit": num(), "resetsAt": pick(nil, 1.7e12, 1.7e12+3.5e6, 1.7e12+9e7, 1.7e12-1), "display": str("3/10", "")}
		if r.IntN(2) == 0 {
			w["remaining"] = num()
		}
		if r.IntN(3) == 0 {
			w["unit"] = str("requests", "credits")
		}
		if r.IntN(2) == 0 {
			w["tokensUsed"] = num()
		}
		if r.IntN(3) == 0 {
			w["valueUsed"] = num()
		}
		if r.IntN(4) == 0 {
			w["estimateWhy"] = str("low", "new", "stale", "odd")
		}
		windows = append(windows, w)
	}
	q := map[string]any{"provider": "anthropic", "account": str("me@example.com", "@x", "plain"), "alias": str("Work"), "plan": str("max", ""), "kind": pick("subscription", "key", "local", "balance"),
		"windows": windows, "last": false, "error": str("401 key refused")}
	if r.IntN(3) == 0 {
		q["resetCredits"] = map[string]any{"count": r.IntN(3), "firstExpiresAt": pick(nil, 1.7e12+7.2e6, 1.7e12-5)}
	}
	if r.IntN(3) == 0 {
		q["until"] = 1.7e12 + float64(r.IntN(1e9))
	}
	if r.IntN(3) == 0 {
		q["readAt"] = pick(1.7e12-30000, 1.7e12-4e6, 1.7e12-2e8)
	}
	live := []any{}
	for i := r.IntN(3); i > 0; i-- {
		d := map[string]any{"terminalId": "t", "session": "s", "seq": i, "asked": str("auto", "claude"), "group": str("group/auto", ""), "model": str("m1"), "effort": nil,
			"tries": pick(1.0, 3.0, []any{map[string]any{"fail": true}, map[string]any{}, map[string]any{"fail": "x"}}), "done": true, "status": str("200", ""), "at": 1.7e12, "ttftMs": pick(nil, 450.0, 1250.0, 50.0, 0.0), "ms": nil}
		if r.IntN(2) == 0 {
			d["rule"] = map[string]any{"id": "cheap", "pick": nil, "held": r.IntN(2) == 0, "when": []any{"short prompt"}}
		}
		live = append(live, d)
	}
	var hs []any
	for _, id := range []string{"claude", "devin", "codex"} {
		h := map[string]any{"id": id, "name": id, "installed": r.IntN(2) == 0, "signedIn": pick(nil, true, false), "inDock": r.IntN(2) == 0, "installLine": "npm i " + id, "loginLine": str(id + " login")}
		if r.IntN(3) == 0 {
			h["routable"] = r.IntN(2) == 0
		}
		hs = append(hs, h)
	}
	withheld := map[string]any{}
	for _, k := range []string{"defaultModel", "endpointInventory", "providerData"} {
		if r.IntN(5) == 0 {
			withheld[k] = true
		}
	}
	s := map[string]any{"status": pick("absent", "offline", "online"), "gateway": pick(nil, map[string]any{"url": "http://127.0.0.1:8317", "source": pick("plugin", "probe")}),
		"gatewaySource": pick("plugin", "probe"), "withheld": withheld, "why": str("switched off"), "defaultModel": str("group/auto"), "providers": float64(r.IntN(3)),
		"models": models, "quotas": []any{q}, "live": live, "harnesses": hs, "checkedAt": 0, "autoGroup": false, "sharedMcp": r.IntN(2) == 0,
		"setup": map[string]any{"installLine": "brew install magpie", "serveLine": "magpie serve", "addSubscriptionLine": "magpie login", "addLocalLine": "ollama", "addGroupLine": nil, "addKeyLine": "k", "installAsksAdmin": r.IntN(2) == 0}}
	if r.IntN(3) > 0 {
		s["mcpServers"] = pick([]any{}, []any{"github", "linear"})
	}
	return s
}

func TestRouteViewMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(3, 8))
	const now = 1.7e12
	var raws [][]byte
	var in bytes.Buffer
	for i := 0; i < 800; i++ {
		s := randRoute(r)
		raw, _ := json.Marshal(s)
		raws = append(raws, raw)
		line, _ := json.Marshal(map[string]any{"state": json.RawMessage(raw), "now": now})
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/route-view.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v: %s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<20)
	n := 0
	for i := 0; sc.Scan(); i++ {
		var s RouteState
		if err := json.Unmarshal(raws[i], &s); err != nil {
			t.Fatal(err)
		}
		st := statusLineOf(&s)
		got := map[string]any{"status": []any{st.Status, st.Text, st.Source, st.Label, st.Line}}
		var ticks [][]any
		for _, h := range s.Harnesses {
			var row []any
			for _, tk := range harnessTicks(h) {
				row = append(row, []any{tk.Label, tk.OK, tk.Line, tk.Dock, tk.Why})
			}
			ticks = append(ticks, row)
		}
		got["ticks"] = ticks
		got["choices"] = routeChoices(s.Models)
		live := []any{}
		for _, d := range s.Live {
			live = append(live, []any{routeHeadOf(d), ruleTitleOf(d), decisionFacts(d)})
		}
		got["live"] = live
		var qs []any
		for _, q := range s.Quotas {
			ws := []any{}
			for _, w := range q.Windows {
				v := windowViewOf(w, now)
				var fill any
				if v.LeftFill != nil {
					fill = *v.LeftFill
				}
				ws = append(ws, []any{v.Name, v.Left, v.Resets, v.Tokens, v.Value, v.Note, fill, v.Hot})
			}
			facts := quotaFacts(q, now)
			if facts == nil {
				facts = []string{}
			}
			qs = append(qs, []any{maskAccount(q.Account), facts, ws})
		}
		got["quotas"] = qs
		got["mcp"] = mcpLibraryLine(s.McpServers)
		a, _ := json.Marshal(got)
		var want, have any
		json.Unmarshal(sc.Bytes(), &want)
		json.Unmarshal(a, &have)
		wa, _ := json.Marshal(want)
		ha, _ := json.Marshal(have)
		if string(wa) != string(ha) {
			t.Fatalf("state %d %s\n got %s\nwant %s", i, raws[i], ha, wa)
		}
		n++
	}
	if n != 800 {
		t.Fatalf("oracle answered %d", n)
	}
}
