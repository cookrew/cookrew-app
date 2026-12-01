package app

import (
	"encoding/json"
	"math/rand/v2"
	"testing"
)

// The phone page's build watch against build-watch.ts (parity/oracle/m17.mjs · watchBuild).
func TestBuildWatchMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(5, 21))
	ids := []any{"b1", "b1", "b2", "", 7, nil, "b3"}
	var qs []m17Q
	for i := 0; i < 1000; i++ {
		var evs []map[string]any
		for n := 1 + r.IntN(8); n > 0; n-- {
			if r.IntN(3) == 0 {
				evs = append(evs, map[string]any{"sight": true})
			} else {
				evs = append(evs, map[string]any{"build": ids[r.IntN(len(ids))]})
			}
		}
		qs = append(qs, m17Q{fn: "watchBuild", q: map[string]any{"events": evs}, got: func() any {
			s := &Store{PhonePage: true}
			reloads, out := 0, []int{}
			for _, e := range evs {
				if b, ok := e["build"]; ok {
					raw, _ := json.Marshal(b)
					s.builds.saw(raw)
				} else if s.reloadOnSight() {
					reloads++
				}
				out = append(out, reloads)
			}
			return out
		}})
	}
	runM17Oracle(t, qs)
	// Not a phone's page: never stale enough to reload (the console has its NewerBuild line).
	s := &Store{}
	s.builds.saw(json.RawMessage(`"a"`))
	s.builds.saw(json.RawMessage(`"b"`))
	if s.reloadOnSight() {
		t.Fatal("a page that is no phone's reloaded")
	}
}
