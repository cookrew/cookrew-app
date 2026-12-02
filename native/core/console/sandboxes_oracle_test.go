package console

import (
	"context"
	"encoding/json"
	"math/rand"
	"testing"
)

// The console's cloud sandboxes against console-cloud-sandboxes.ts over
// shared/cloud-sandboxes.ts: one scripted registry answer per case, and
// what each side asked, said, and whether it told the session.
func TestSandboxesAgainstTS(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(8))
	statuses := []int{0, 200, 200, 200, 200, 200, 201, 201, 202, 204, 401, 404, 409, 500, 503}
	kinds := []string{"providers", "orders", "order", "end"}
	full := 0
	defer func() { t.Logf("%d cases answered a list with rows", full) }()
	for i := 0; i < 3000; i++ {
		kind := kinds[r.Intn(len(kinds))]
		status := statuses[r.Intn(len(statuses))]
		token := []string{"", "tok"}[min(1, r.Intn(6))]
		body := sbBody(r, kind)
		var arg any
		provider, task, id := sbID(r), "", sbID(r)
		if kind == "order" {
			if r.Intn(2) == 0 {
				task = rstr(r, 6)
			}
			arg = map[string]any{"provider": provider, "firstTask": task}
		} else if kind == "end" {
			arg = id
		}
		want := o.ask("cloud", kind, arg, token, status, body)

		type call struct {
			Method string `json:"method"`
			Path   string `json:"path"`
			Body   any    `json:"body"`
			Auth   any    `json:"auth"`
		}
		calls := []call{}
		refused := 0
		raw, _ := json.Marshal(body)
		sb := &Sandboxes{
			Registry: func(_ context.Context, method, path string, b any, headers map[string]string) Answer {
				var bb any
				if b != nil {
					bb = b
				}
				calls = append(calls, call{method, path, bb, headers["authorization"]})
				return Answer{Status: status, Body: raw}
			},
			Fresh:   func(context.Context) string { return token },
			Refused: func() { refused++ },
		}
		var answer json.RawMessage
		ctx := context.Background()
		switch kind {
		case "providers":
			answer, _ = sb.SandboxProviders(ctx)
		case "orders":
			answer, _ = sb.SandboxOrders(ctx)
		case "order":
			answer, _ = sb.SandboxOrder(ctx, provider, task)
		default:
			answer, _ = sb.SandboxEnd(ctx, id)
		}
		{
			var w struct {
				Answer struct {
					Ok    bool
					Value any
				}
			}
			json.Unmarshal(want, &w)
			if l, isList := w.Answer.Value.([]any); w.Answer.Ok && isList && len(l) > 0 {
				full++
			}
		}
		got := asJSON(map[string]any{"answer": answer, "calls": calls, "refused": refused})
		if !same(got, want) {
			t.Fatalf("case %d %s %v status %d token %q body %s\n go %s\n ts %s", i, kind, arg, status, token, raw, got, want)
		}
	}
}

func sbID(r *rand.Rand) string {
	return []string{"o1", "prov-1", "A_b-9", "", "bad id", "x/y", "é", "0123456789012345678901234567890123456789012345678901234567890123", "01234567890123456789012345678901234567890123456789012345678901234"}[r.Intn(9)]
}

// sbBody is something a registry might answer: a list of rows, a row, a refusal, or junk.
func sbBody(r *rand.Rand, kind string) any {
	switch r.Intn(8) {
	case 0:
		return nil
	case 1:
		return []any{1, "x"}
	case 2:
		return map[string]any{"error": sbPick(r, "limit", "full", "not_found", "sandbox_device", "unauthenticated", "nope", 7, rstr(r, 70)), "message": sbPick(r, nil, "", " \t", "No.\nreally", rstr(r, 8), 3)}
	case 3:
		return sbOrder(r)
	}
	list := []any{}
	for n := r.Intn(4); n > 0; n-- {
		if kind == "providers" {
			list = append(list, sbOffer(r))
		} else {
			list = append(list, sbOrder(r))
		}
	}
	key := map[string]string{"providers": "providers"}[kind]
	if key == "" {
		key = "orders"
	}
	if r.Intn(10) == 0 {
		key = "rows"
	}
	if r.Intn(9) == 0 {
		return map[string]any{key: "not a list"}
	}
	return map[string]any{key: list}
}

// sbPick is mostly the first (a value that reads), else any of them.
func sbPick(r *rand.Rand, xs ...any) any {
	if r.Intn(4) > 0 {
		return xs[0]
	}
	return xs[r.Intn(len(xs))]
}

func sbOffer(r *rand.Rand) any {
	if r.Intn(10) == 0 {
		return sbPick(r, nil, "x", []any{})
	}
	m := map[string]any{
		"account":  sbPick(r, "ada", "", 5, rstr(r, 70)),
		"deviceId": sbPick(r, "dev-1", "", "d"),
		"name":     sbPick(r, "Cookrew Cloud", " ", "\u0001Name\u0085", rstr(r, 30), nil),
		"official": sbPick(r, true, false, "true", 1),
		"online":   sbPick(r, true, false, nil),
	}
	if r.Intn(3) > 0 {
		m["sandboxes"] = map[string]any{"capacity": sbPick(r, 4, 0, -1, 2.5, "4"), "free": sbPick(r, 1, 0, nil), "lifetimeMs": sbPick(r, 86400000, 1e21)}
	}
	if r.Intn(3) > 0 {
		m["models"] = map[string]any{"origin": sbPick(r, "https://m.example", 3, ""), "models": sbPick(r, []any{"a", "b"}, []any{}, []any{"a", ""}, []any{1}, "a")}
	}
	return m
}

func sbOrder(r *rand.Rand) any {
	if r.Intn(10) == 0 {
		return sbPick(r, nil, 3, []any{"x"})
	}
	m := map[string]any{
		"id":        sbPick(r, "o1", "", 9),
		"user":      sbPick(r, "drej", "u"),
		"provider":  sbPick(r, map[string]any{"account": "ada", "deviceId": "dev-1"}, map[string]any{"account": ""}, "p", nil, map[string]any{"account": "a", "deviceId": rstr(r, 70)}),
		"name":      sbPick(r, "Sandbox one", "", rstr(r, 90)),
		"state":     sbPick(r, "queued", "starting", "joined", "ready", "failed", "ending", "ended", "lost", 1),
		"createdAt": sbPick(r, 1795000000000, -1, "1", 0),
		"endsAt":    sbPick(r, 1795086400000, 0.5),
	}
	if r.Intn(2) == 0 {
		m["firstTask"] = sbPick(r, "do it", "", 4, rstr(r, 10))
	}
	if r.Intn(2) == 0 {
		m["deviceId"] = sbPick(r, "sb-1", "", nil)
	}
	if r.Intn(2) == 0 {
		m["error"] = sbPick(r, "It broke.\u0007", "  ", 5, rstr(r, 12))
	}
	return m
}
