package app

import (
	"context"
	"encoding/json"
	"math/rand/v2"
	"testing"
)

// The sandbox hosts' flow against routing/sandbox-hosts.ts (teams.mjs ·
// sandboxHosts / sandboxCreate / sandboxDestroy): the same cases drive both
// sides — which machines there are, what each answers, and what the module makes
// of it.
func TestP5SandboxHostsMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(11, 8))
	rows := func(n int) []map[string]any {
		out := []map[string]any{}
		for i := 0; i < n; i++ {
			row := map[string]any{"sandboxId": "isb-" + string(rune('a'+i)), "name": "Sandbox", "startedAt": 1, "endAt": 2, "step": "ready", "deviceId": "d", "error": nil}
			switch r.IntN(6) {
			case 0:
				row["name"] = "\x01 İ \u009f"
			case 1:
				row["step"] = "nonsense"
			case 2:
				delete(row, "sandboxId")
			case 3:
				row["noAnswer"] = true
			}
			out = append(out, row)
		}
		return out
	}
	var cases []teamsCase
	for i := 0; i < 400; i++ {
		machines := []map[string]any{}
		answers := map[string]any{}
		for j := r.IntN(4); j > 0; j-- {
			id := "m" + string(rune('0'+j))
			m := map[string]any{"id": id, "name": "Machine " + id, "online": r.IntN(4) > 0, "current": r.IntN(5) == 0, "sandbox": r.IntN(6) == 0}
			machines = append(machines, m)
			switch r.IntN(5) {
			case 0:
				answers[id] = map[string]any{"status": 404, "body": map[string]any{"error": "not a sandbox host"}}
			case 1:
				answers[id] = map[string]any{"status": 200, "body": map[string]any{"ok": true, "sandboxes": rows(r.IntN(3))}}
			case 2:
				answers[id] = map[string]any{"status": 502, "body": map[string]any{"ok": false, "why": "E2B is down"}}
			case 3:
				answers[id] = map[string]any{"status": 0, "body": nil}
			case 4:
				answers[id] = map[string]any{"status": 200, "body": map[string]any{"ok": true, "sandboxes": "no"}}
			}
		}
		local := any(nil)
		switch r.IntN(4) {
		case 0:
			local = map[string]any{"ok": true, "value": rows(r.IntN(3))}
		case 1:
			local = map[string]any{"ok": false, "why": "no E2B here"}
		case 2:
			local = map[string]any{"ok": false}
		case 3:
			local = nil
		}
		var only []string
		var onlyJS any
		if r.IntN(3) == 0 {
			only = []string{"m1", "m3"}
			onlyJS = only
		}
		c := map[string]any{
			"thisName": "This computer", "only": onlyJS,
			"hasMachines": r.IntN(5) > 0, "hasList": r.IntN(6) > 0, "hasCall": r.IntN(6) > 0,
			"machines": machines, "local": local, "answers": answers,
			"host":      map[string]any{"machineId": "m1", "local": r.IntN(2) == 0},
			"task":      pickStr(r, []string{"", "  ", "run the tests", "İlkay üret"}),
			"id":        pickStr(r, []string{"isb-1", "a b", "x/y", "İ"}),
			"hasCreate": r.IntN(2) == 0, "hasDestroy": r.IntN(2) == 0,
			"createAnswer":  map[string]any{"ok": r.IntN(2) == 0, "why": pickStr(r, []string{"", "no room"})},
			"destroyAnswer": map[string]any{"ok": r.IntN(2) == 0, "why": pickStr(r, []string{"", "gone already"})},
		}
		api := p5SandboxAPIFrom(c)
		ours := []map[string]any{}
		for _, h := range p5ReadSandboxHosts(context.Background(), api, "This computer", p5OnlyOf(only)) {
			ids := []any{}
			for _, row := range h.Rows {
				if row.SandboxID == "" {
					ids = append(ids, nil)
					continue
				}
				ids = append(ids, row.SandboxID)
			}
			var problem any
			if h.Problem != "" {
				problem = h.Problem
			}
			ours = append(ours, map[string]any{"machineId": h.MachineID, "name": h.Name, "local": h.Local, "rows": ids, "problem": problem})
		}
		host := p5SandboxHost{MachineID: c["host"].(map[string]any)["machineId"].(string), Local: c["host"].(map[string]any)["local"].(bool)}
		create := p5CreateOn(context.Background(), api, host, c["task"].(string))
		destroy := p5DestroyOn(context.Background(), api, host, c["id"].(string))
		cases = append(cases,
			teamsCase{call: oracleCall{"sandboxHosts", []any{c}}, ours: p5AsJSON(ours)},
			teamsCase{call: oracleCall{"sandboxCreate", []any{c}}, ours: create},
			teamsCase{call: oracleCall{"sandboxDestroy", []any{c}}, ours: destroy})
	}
	checkTeams(t, cases)
}

func pickStr(r *rand.Rand, options []string) string { return options[r.IntN(len(options))] }

// p5AsJSON is v as the oracle's answer decodes ([]string inside a map is []any there).
func p5AsJSON(v any) any {
	raw, _ := json.Marshal(v)
	var out any
	json.Unmarshal(raw, &out)
	return out
}

// p5OnlyOf is the `only` set: nil when the case has none.
func p5OnlyOf(ids []string) map[string]bool {
	if ids == nil {
		return nil
	}
	out := map[string]bool{}
	for _, id := range ids {
		out[id] = true
	}
	return out
}

// p5SandboxAPIFrom builds the fake api a case describes, as teams.mjs does.
func p5SandboxAPIFrom(c map[string]any) p5SandboxAPI {
	api := p5SandboxAPI{}
	b, _ := json.Marshal(c)
	var decoded struct {
		HasMachines bool                       `json:"hasMachines"`
		HasList     bool                       `json:"hasList"`
		HasCall     bool                       `json:"hasCall"`
		HasCreate   bool                       `json:"hasCreate"`
		HasDestroy  bool                       `json:"hasDestroy"`
		Machines    []p5SandboxMachine         `json:"machines"`
		Local       json.RawMessage            `json:"local"`
		Answers     map[string]json.RawMessage `json:"answers"`
		Create      json.RawMessage            `json:"createAnswer"`
		Destroy     json.RawMessage            `json:"destroyAnswer"`
	}
	json.Unmarshal(b, &decoded)
	if decoded.HasMachines {
		api.Machines = func(context.Context) ([]p5SandboxMachine, bool) { return decoded.Machines, true }
	}
	if decoded.HasList {
		api.List = func(context.Context) (p5SandboxAnswer, bool) {
			if string(decoded.Local) == "null" {
				return p5SandboxAnswer{}, true
			}
			// The module trusts the bridge's rows as they come (main parses them); so does this,
			// or the two sides would disagree about a row the module keeps and a parse drops.
			var a struct {
				OK    bool           `json:"ok"`
				Why   string         `json:"why"`
				Value []p5SandboxRow `json:"value"`
			}
			if json.Unmarshal(decoded.Local, &a) != nil {
				return p5SandboxAnswer{}, true
			}
			if !a.OK {
				return p5SandboxAnswer{Why: a.Why, HasWhy: a.Why != ""}, true
			}
			return p5SandboxAnswer{OK: true, Rows: a.Value}, true
		}
	}
	if decoded.HasCall {
		api.Call = func(_ context.Context, id, _, _ string, _ map[string]any) (p5SandboxAnswer, bool) {
			raw, ok := decoded.Answers[id]
			if !ok {
				return p5SandboxAnswer{Status: 404, Body: json.RawMessage(`{"error":"not a sandbox host"}`)}, true
			}
			var a struct {
				Status int             `json:"status"`
				Body   json.RawMessage `json:"body"`
			}
			json.Unmarshal(raw, &a)
			return p5SandboxAnswer{Status: a.Status, Body: a.Body, OK: a.Status >= 200 && a.Status < 300}, true
		}
	}
	if decoded.HasCreate {
		api.Create = func(context.Context, map[string]any) p5SandboxAnswer { return p5SandboxYesNo(decoded.Create) }
	}
	if decoded.HasDestroy {
		api.Destroy = func(context.Context, string) p5SandboxAnswer { return p5SandboxYesNo(decoded.Destroy) }
	}
	return api
}
