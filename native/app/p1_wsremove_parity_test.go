package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// Remove… on the wall: the sheet on a plan with agents, a note, a browser, a kept
// folder and a worktree that may go (ref-p5.mjs wsremove). The card's own rect:
// the reference mounts the sheet alone, Go draws the wall behind it.
func TestP1ParityWorkspaceRemove(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	settle()
	s.wall = &workspaceWall{}
	s.wall.remove = &workspaceRemove{id: "w-docs", plan: &source.WorkspaceRemovePlan{ID: "w-docs", Name: "Docs Site",
		Stops: []string{"Planner", "Scout"}, Notes: 1, Browsers: 1, Keeps: []string{"~/docs", "~/wt/docs-review"},
		Forks: []source.WorkspaceFork{{Worktree: "~/wt/docs-review", Branch: "review/docs", Removable: true}}}}
	p5Shot(t, "wsremove", s, 1180, 760, image.Rect(410, 263, 770, 497), 4.5, 0.06)
}
