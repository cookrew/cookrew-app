//go:build !js && !windows

package daemon

import (
	"encoding/json"
	"sort"
	"strings"
	"testing"
	"time"
)

// TestRealCookrewdOwnDoorCost: what one ask costs through the door, beside the channel it
// replaced, on a real daemon. Said, not held to a number: a machine under load moves both.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run OwnDoorCost -v
func TestRealCookrewdOwnDoorCost(t *testing.T) {
	owner, ctx, _ := ownDoorDaemon(t, 18699)
	// Some cards, so the answers have a body to carry.
	for i := 0; i < 12; i++ {
		if _, err := viaChannel[struct{ ID string }](t, ctx, owner, "terminal:create", map[string]string{"name": "Cost " + string(rune('a'+i)), "preset": "Shell", "command": ""}); err != nil {
			t.Fatal(err)
		}
	}
	measure := func(what string, n int, channel, door func() (int, error)) {
		t.Helper()
		run := func(ask func() (int, error)) (time.Duration, time.Duration, int) {
			took := make([]time.Duration, 0, n)
			size := 0
			for i := 0; i < n; i++ {
				at := time.Now()
				bytes, err := ask()
				if err != nil {
					t.Fatalf("%s: %v", what, err)
				}
				took = append(took, time.Since(at))
				size = bytes
			}
			sort.Slice(took, func(i, j int) bool { return took[i] < took[j] })
			return took[n/2], took[n*95/100], size
		}
		// Warm both, then each in turn twice so neither always goes first.
		run(channel)
		run(door)
		c50, c95, size := run(channel)
		d50, d95, _ := run(door)
		t.Logf("%-28s %7d bytes  channel p50 %-9v p95 %-9v  door p50 %-9v p95 %-9v", what, size, c50, c95, d50, d95)
	}
	raw := func(channel string, args ...any) func() (int, error) {
		return func() (int, error) {
			v, err := viaChannel[json.RawMessage](t, ctx, owner, channel, args...)
			return len(v), err
		}
	}
	measure("the roster", 200, raw("agents:list"), func() (int, error) {
		got, err := owner.Roster(ctx)
		b, _ := json.Marshal(got)
		return len(b), err
	})
	measure("the workspaces", 200, raw("workspace:list"), func() (int, error) {
		got, err := owner.Workspaces(ctx)
		return len(got), err
	})
	measure("every card's dials", 200, raw("tuning:list"), func() (int, error) {
		got, err := owner.ListTuning(ctx)
		return len(got), err
	})
	measure("the canvas (a device's read)", 200, raw("workspace:get"), func() (int, error) {
		got, err := owner.Own().Workspace(ctx)
		return len(got), err
	})
	measure("the log, 500 rows", 100, raw("events:query", map[string]any{"since": 0, "limit": 500}), func() (int, error) {
		got, err := owner.QueryEvents(ctx, map[string]any{"since": 0, "limit": 500})
		b, _ := json.Marshal(got)
		return len(b), err
	})
	// A canvas with a long note on it: what a large answer costs each way.
	if _, err := owner.AddNode(ctx, map[string]any{"kind": "note", "name": "Long", "text": strings.Repeat("the quick brown fox jumps over the lazy dog. ", 8000), "position": map[string]float64{"x": 40, "y": 40}}); err != nil {
		t.Fatal(err)
	}
	measure("a canvas with a long note", 60, raw("workspace:get"), func() (int, error) {
		got, err := owner.Own().Workspace(ctx)
		return len(got), err
	})
}
