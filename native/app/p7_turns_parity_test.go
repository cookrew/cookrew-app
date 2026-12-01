package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// TeamTurnChooser.tsx inside the fork picker: Planner's mode chip opened on
// the three checkpoints ref-p7-shots.mjs · turns names (change them together).

var p7Turns = []source.TurnRecord{
	{Index: 1, Title: "Read the merged changes since v1.3", Prompt: "What changed since v1.3?"},
	{Index: 2, Prompt: "Draft the v1.4 release notes from the merged changes, grouped by area, with the breaking changes first and a migration note for each"},
	{Index: 3},
}

func p7Fork(t *testing.T) *Store {
	s := p3Store(t, StopWorkspaces)
	s.List.ActiveID = "demo-ws"
	s.teams.fork = newTeamFork(s.Workspace, map[string]bool{"rr-planner": true})
	s.teams.fork.teams = p3JSON[[]source.TeamMeta](t, p3Teams)
	s.teams.fork.expanded["rr-planner"] = true
	turns := append([]source.TurnRecord(nil), p7Turns...)
	s.teams.fork.turns["rr-planner"] = &turns
	return s
}

// The panel, and the chooser under Planner's row on its own.
var (
	p7ForkPanel = image.Rect(250, 68, 930, 692)
	p7Chooser   = image.Rect(266, 188, 914, 298)
)

func TestP7ParityTeamTurns(t *testing.T) {
	p7Shot(t, "team-turns", p7Fork(t), p7ForkPanel, 4.5, .06)
	p7Shot(t, "team-turns", p7Fork(t), p7Chooser, 4.5, .06)
}

func TestP7ParityTeamAssemble(t *testing.T) {
	s := p7Fork(t)
	s.teams.fork.choices["rr-planner"] = terminalChoice{Mode: "assembled", TurnIndexes: []int{1, 3}}
	p7Shot(t, "team-assemble", s, p7ForkPanel, 4.5, .06)
	p7Shot(t, "team-assemble", s, p7Chooser, 4.5, .06)
}
