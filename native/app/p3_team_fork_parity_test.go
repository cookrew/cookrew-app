package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

func TestP3ParityTeamFork(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.teams.fork = newTeamFork(s.Workspace, map[string]bool{"rr-planner": true})
	s.teams.fork.teams = p3JSON[[]source.TeamMeta](t, p3Teams)
	p3Shot(t, "team-fork", s, image.Rect(250, 90, 930, 670) /* the panel; the board behind it is its own */, 4.5, .06)
}
