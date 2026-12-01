package app

import (
	"encoding/json"
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// p8RouteJSON is a Route as console-route.ts writes one (nil: null).
func p8RouteJSON(r *console.Route) any {
	if r == nil {
		return nil
	}
	if r.Kind != "machine" {
		return map[string]any{"kind": r.Kind}
	}
	m := map[string]any{"kind": r.Kind, "machine": r.Machine, "workspace": nil, "agent": nil, "side": r.Side}
	if r.Workspace != "" {
		m["workspace"] = r.Workspace
	}
	if r.Agent != "" {
		m["agent"] = r.Agent
	}
	if r.Full {
		m["full"] = true
	}
	if r.Item != "" {
		m["item"] = r.Item
	}
	return m
}

// The worker's message and its note against console-push.ts (parity/oracle/m17.mjs).
func TestConsoleLandingMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(8, 1))
	mac := "1f2e3d4c-5b6a-8798-a9b0-c1d2e3f40516"
	bits := []string{"/d/" + mac, "/w/w1", "/a/a7", "/w/", "?side=items", "&item=n1", "?full=1", "/auth/complete", "?code=x&state=y",
		"/", "//", "\\", "\\\\evil.example", "/./", "/../", "%2e%2e", "%2F", "\t", "\n", " ", "#frag", "?", "&", "é", "中", "/x", "\x01"}
	path := func() string {
		var b strings.Builder
		switch r.IntN(8) {
		case 0:
			b.WriteString("/") // then whatever: "/\\host", "/\t/host" start a host of their own
		case 1:
			b.WriteString([]string{"/\\evil.example/d/" + mac, "/\t/evil.example/d/" + mac, "/\\[::1]/d/" + mac, "/\\ex%41mple/x"}[r.IntN(4)])
		default:
			b.WriteString("/d/" + mac)
		}
		for n := r.IntN(5); n > 0; n-- {
			b.WriteString(bits[r.IntN(len(bits))])
		}
		return b.String()
	}
	var qs []m17Q
	for i := 0; i < 2500; i++ {
		var data any
		switch r.IntN(8) {
		case 0:
			data = []any{"x"}
		case 1:
			data = map[string]any{"type": "other", "path": path()}
		case 2:
			data = map[string]any{"type": consoleOpenMessage, "path": 5}
		default:
			data = map[string]any{"type": consoleOpenMessage, "path": path()}
		}
		raw, _ := json.Marshal(data)
		qs = append(qs, m17Q{fn: "openMessage", q: map[string]any{"data": string(raw)}, got: func() any { return p8RouteJSON(openMessageRoute(raw)) }})

		now := 1_795_000_000_000.0
		var note any
		switch r.IntN(6) {
		case 0:
			note = nil
		case 1:
			note = map[string]any{"path": path(), "at": "1"}
		case 2:
			note = map[string]any{"path": path()}
		default:
			note = map[string]any{"path": path(), "at": now - float64([]int{0, 1000, 119_999, 120_000, 120_001, -5000}[r.IntN(6)])}
		}
		nb, _ := json.Marshal(note)
		qs = append(qs, m17Q{fn: "pendingOpen", q: map[string]any{"note": string(nb), "now": now}, got: func() any {
			return map[string]any{"route": p8RouteJSON(pendingRoute(nb, now)), "deleted": true} // taken whenever it reads as JSON: deleted before it is looked at
		}})
	}
	runM17Oracle(t, qs)
}
