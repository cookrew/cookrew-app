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
// p3PetCrew is the fixture brought to the shot's crew.
func p3PetCrew(t *testing.T) *Store {
	t.Helper()
	s := p3Store(t, StopAgents)
	s.p6.faceAt = func() float64 { return 0 }
	ws := s.openWorkspace()
	for i := range ws.Agents {
		if ws.Agents[i].ID == "rr-notes" {
			ws.Agents[i].Phase = "done"
		}
		act := s.Activity[ws.Agents[i].ID]
		act.UpdatedAt = p3PetNow - 60_000
		s.Activity[ws.Agents[i].ID] = act
	}
	return s
}

const p3PetNow = 1_796_127_037_979.0

func TestP3ParityAgentPets(t *testing.T) {
	s := p3PetCrew(t)
	now := p3PetNow
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#f4efe4")).Children(func() {
			// 748: the shot's stageFloorNow() (its run step returns it).
			s.agentPetsView(c, InkOf(s.Skin, false), 1180, 760, HeaderH, 748, now)
		})
	}
	p3ShotOf(t, "agent-pets", view, image.Rect(1120, 510, 1180, 750), 4.5, .06)
}

// AgentPetCard: the working face pressed, its AgentCard floated beside the
// troop, its × there as App passes onDelete. Data: ref-p3-shots.mjs · agent-pet-card.
func TestP3ParityAgentPetCard(t *testing.T) {
	s := p3PetCrew(t)
	s.pets.ensure()
	s.pets.agents.open = "rr-reviewer"
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#f4efe4")).Children(func() {
			s.agentPetsView(c, InkOf(s.Skin, false), 1180, 760, HeaderH, 748, p3PetNow)
		})
	}
	p3ShotOf(t, "agent-pet-card", view, image.Rect(855, 465, 1135, 739), 4.5, .06)
}

// The browsers' and notes' troop down the left (ItemPets.tsx over PetTroop.tsx),
// mounted the same way. Data: ref-p3-shots.mjs · item-pets.
func TestP3ParityItemPets(t *testing.T) {
	s := p3PetCrew(t)
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#f4efe4")).Children(func() {
			// busy: the shot's busyAgentsKey (its run step returns it).
			s.itemPetsView(c, InkOf(s.Skin, false), 1180, 760, HeaderH, 748, "", []string{"rr-planner", "ds-writer", "rr-reviewer"})
		})
	}
	p3ShotOf(t, "item-pets", view, image.Rect(0, 530, 60, 750), 4.5, .06)
}

// The same troop tucked by its grip: one coin, the count on it.
// Data: ref-p3-shots.mjs · item-pets-tucked.
func TestP3ParityItemPetsTucked(t *testing.T) {
	s := p3PetCrew(t)
	s.pets.ensure()
	s.pets.items.tucked = true
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#f4efe4")).Children(func() {
			s.itemPetsView(c, InkOf(s.Skin, false), 1180, 760, HeaderH, 748, "", []string{"rr-planner", "ds-writer", "rr-reviewer"})
		})
	}
	p3ShotOf(t, "item-pets-tucked", view, image.Rect(0, 640, 70, 750), 4.5, .06)
}
