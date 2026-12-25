//go:build !js && !windows

package daemon

import (
	"encoding/json"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// TestRealCookrewdOwnDoorCost: what one ask costs at the machine's own window, through its
// own door (the owner link's pipe), beside the same ask by a paired device on the machine's
// listener over loopback, on a real daemon. Said, not held to a number: a machine under load
// moves both.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run OwnDoorCost -v
func TestRealCookrewdOwnDoorCost(t *testing.T) {
	const port = 18699
	owner, ctx, base := ownDoorDaemon(t, port)
	device := pairedDevice(t, base, port)
	// Some cards, so the answers have a body to carry.
	for i := 0; i < 12; i++ {
		if _, err := owner.CreateTerminal(ctx, map[string]any{"name": "Cost " + string(rune('a'+i)), "preset": "Shell", "command": ""}); err != nil {
			t.Fatal(err)
		}
	}
	measure := func(what string, n int, ask func(m *source.Remote) (int, error)) {
		t.Helper()
		run := func(m *source.Remote) (time.Duration, time.Duration, int) {
			took := make([]time.Duration, 0, n)
			size := 0
			for i := 0; i < n; i++ {
				at := time.Now()
				bytes, err := ask(m)
				if err != nil {
					t.Fatalf("%s: %v", what, err)
				}
				took = append(took, time.Since(at))
				size = bytes
			}
			sort.Slice(took, func(i, j int) bool { return took[i] < took[j] })
			return took[n/2], took[n*95/100], size
		}
		// Warm both, then each in turn so neither always goes first.
		run(device)
		run(owner.Own())
		l50, l95, size := run(device)
		d50, d95, _ := run(owner.Own())
		t.Logf("%-28s %7d bytes  loopback p50 %-9v p95 %-9v  own door p50 %-9v p95 %-9v", what, size, l50, l95, d50, d95)
	}
	measure("the roster", 200, func(m *source.Remote) (int, error) {
		got, err := m.Roster(ctx)
		b, _ := json.Marshal(got)
		return len(b), err
	})
	measure("the workspaces", 200, func(m *source.Remote) (int, error) {
		got, err := m.Workspaces(ctx)
		return len(got), err
	})
	measure("every card's dials", 200, func(m *source.Remote) (int, error) {
		got, err := m.ListTuning(ctx)
		return len(got), err
	})
	measure("the canvas", 200, func(m *source.Remote) (int, error) {
		got, err := m.Workspace(ctx)
		return len(got), err
	})
	measure("the log, 500 rows", 100, func(m *source.Remote) (int, error) {
		got, err := m.QueryEvents(ctx, map[string]any{"since": 0, "limit": 500})
		b, _ := json.Marshal(got)
		return len(b), err
	})
	// A canvas with a long note on it: what a large answer costs each way.
	if _, err := owner.AddNode(ctx, map[string]any{"kind": "note", "name": "Long", "text": strings.Repeat("the quick brown fox jumps over the lazy dog. ", 8000), "position": map[string]float64{"x": 40, "y": 40}}); err != nil {
		t.Fatal(err)
	}
	measure("a canvas with a long note", 60, func(m *source.Remote) (int, error) {
		got, err := m.Workspace(ctx)
		return len(got), err
	})
}
