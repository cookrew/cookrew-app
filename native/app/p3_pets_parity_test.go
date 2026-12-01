package app

import (
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

// The agents' troop (pets/AgentPets.tsx over PetTroop.tsx). The renderer never
// mounts it (App.tsx draws it only off the stage, and MainView is only
// 'stage'), and neither does the native view; the reference mounts AgentPets
// itself on the demo's crew (ref-p3-shots.mjs · agent-pets, the faces' blink
// and lap held at frame 0) over plain paper, and so does this.
//
// The demo's crew is live: at the shot Notes had finished too (read), and all
// four had been active within the last few minutes (the shot's run step
// returns the rows). The fixture is a day older, so its crew is brought to
// the same state here: Notes done, everyone a minute ago.
func TestP3ParityAgentPets(t *testing.T) {
	s := p3Store(t, StopAgents)
	s.p6.faceAt = func() float64 { return 0 }
	const now = 1_796_127_037_979.0
	ws := s.openWorkspace()
	for i := range ws.Agents {
		if ws.Agents[i].ID == "rr-notes" {
			ws.Agents[i].Phase = "done"
		}
		act := s.Activity[ws.Agents[i].ID]
		act.UpdatedAt = now - 60_000
		s.Activity[ws.Agents[i].ID] = act
	}
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#f4efe4")).Children(func() {
			// 748: the shot's stageFloorNow() (its run step returns it).
			s.agentPetsView(c, InkOf(s.Skin, false), 1180, 760, HeaderH, 748, now)
		})
	}
	p3ShotOf(t, "agent-pets", view, image.Rect(1120, 510, 1180, 750), 4.5, .06)
}
