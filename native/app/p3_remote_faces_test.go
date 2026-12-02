package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// A fresh store's devices stop, every machine another one's: its agents' faces are
// drawn (and their places noted for the remote card) before anything made the bar's
// maps. The console entering a machine is that store, and drawing it was
// "assignment to entry in nil map" — the Wasm console exited (found by the preview).
func TestP3RemoteFacesOnAFreshStore(t *testing.T) {
	fx := loadFixture(t)
	s := &Store{stop: StopDevices, Skin: "ink"}
	s.Machines = append([]Machine(nil), fx.Machines...)
	faces := 0
	for i := range s.Machines {
		s.Machines[i].Local = false
		if s.Machines[i].Snapshot != nil {
			for _, w := range s.Machines[i].Snapshot.Workspaces {
				faces += len(w.Agents)
			}
		}
	}
	if faces == 0 {
		t.Fatal("the fixture has no remote agent to draw")
	}
	// The stop alone: what draws it must not lean on the bar having made the maps first.
	ui.Render(func(c *ui.Context) { s.stopDevices(c, InkOf(s.pageSkin(), s.night(c)), 1400, 900) }, 1400, 900, 1)
	if len(s.m17.faceSeen) == 0 {
		t.Fatal("no remote face was drawn")
	}
}
