package app

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Removing a workspace (WorkspaceRemoveSheet.tsx, workspace-door.ts ·
// removeLines, workspace-wall-actions.ts · planRemove): the sheet says what
// goes and what stays before anything is done; the last workspace stays.

type workspaceRemove struct {
	id       string
	plan     *source.WorkspaceRemovePlan
	worktree bool
	busy     bool
	problem  string
}

func countOf(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", word)
	}
	return fmt.Sprintf("%d %ss", n, word)
}

// namesLine is workspace-door.ts · namesLine: "a, b and c", "a, b, c and 2 more".
func namesLine(names []string, shown int) string {
	switch {
	case len(names) == 0:
		return ""
	case len(names) == 1:
		return names[0]
	case len(names) > shown:
		return fmt.Sprintf("%s and %d more", strings.Join(names[:shown], ", "), len(names)-shown)
	}
	return strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1]
}

// removeLines is workspace-door.ts · removeLines.
func removeLines(plan source.WorkspaceRemovePlan, done, worktreeGoes bool) []string {
	stop, del, leave, drop := "Stops", "Deletes", "Leaves", "Removes"
	if done {
		stop, del, leave, drop = "Stopped", "Deleted", "Left", "Removed"
	}
	var lines []string
	if len(plan.Stops) > 0 {
		lines = append(lines, fmt.Sprintf("%s %s: %s.", stop, countOf(len(plan.Stops), "agent"), namesLine(plan.Stops, 3)))
	} else {
		lines = append(lines, "No agents to stop.")
	}
	var goes []string
	if plan.Notes > 0 {
		goes = append(goes, countOf(plan.Notes, "note"))
	}
	if plan.Browsers > 0 {
		goes = append(goes, countOf(plan.Browsers, "browser"))
	}
	if len(goes) > 0 {
		lines = append(lines, fmt.Sprintf("%s %s.", del, strings.Join(goes, " and ")))
	}
	forked := map[string]bool{}
	for _, f := range plan.Forks {
		forked[f.Worktree] = true
	}
	var folders []string
	for _, d := range plan.Keeps {
		if !forked[d] {
			folders = append(folders, d)
		}
	}
	if len(folders) > 0 {
		lines = append(lines, fmt.Sprintf("%s %s on disk.", leave, namesLine(folders, 2)))
	}
	for _, f := range plan.Forks {
		if f.Removable && worktreeGoes {
			lines = append(lines, fmt.Sprintf("%s worktree %s and branch %s.", drop, f.Worktree, f.Branch))
			continue
		}
		line := fmt.Sprintf("%s worktree %s and branch %s.", leave, f.Worktree, f.Branch)
		if f.Reason != "" {
			line += " " + f.Reason
		}
		lines = append(lines, line)
	}
	return lines
}

func (s *Store) askRemoveWorkspace(wall *workspaceWall, id string) {
	backend, ok := s.src.(source.WorkspaceRemoval)
	if !ok || len(s.List.Workspaces) <= 1 {
		return
	}
	r := &workspaceRemove{id: id}
	wall.remove = r
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		plan, err := backend.WorkspaceRemovePlan(ctx, id)
		s.update(func() {
			if wall.remove != r {
				return
			}
			if err != nil {
				r.problem = workspaceError(err)
				return
			}
			if plan.ID == id { // a late answer about another workspace never reaches the sheet
				r.plan = &plan
			}
		})
	}()
}

func (s *Store) confirmRemoveWorkspace(wall *workspaceWall, r *workspaceRemove) {
	backend, ok := s.src.(source.WorkspaceRemoval)
	if !ok || r.busy || r.plan == nil {
		return
	}
	r.busy, r.problem = true, ""
	id, worktree, active := r.id, r.worktree, s.List.ActiveID
	// The live one is left first, for another (planRemove).
	switchTo := ""
	if id == active {
		for _, w := range s.List.Workspaces {
			if w.ID != id {
				switchTo = w.ID
				break
			}
		}
	}
	s.stateRev++
	s.listRev++
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		var err error
		if switchTo != "" {
			_, err = s.src.SwitchWorkspace(ctx, switchTo)
		}
		notice := ""
		if err == nil {
			notice, err = backend.RemoveWorkspace(ctx, id, worktree)
		}
		list, listErr := s.src.Workspaces(ctx)
		state, stateErr := s.src.Workspace(ctx)
		s.update(func() {
			if listErr == nil {
				s.applyList(list)
			}
			if stateErr == nil {
				s.applyWorkspace(state)
			}
			if wall.remove != r {
				return
			}
			r.busy = false
			if err != nil {
				r.problem = workspaceError(err)
				return
			}
			wall.remove = nil
			// The list lost it; the pick stays where it was, held within the row (stepPick).
			wall.pick = stepPick(wall.pick, len(s.List.Workspaces)+1, 0)
			if s.open == id {
				s.open = ""
			}
			if notice != "" {
				s.announce("Some of it stayed", notice, nowMilli()) // WorkspaceWallHost.tsx · remove
			}
		})
	}()
}

func removeID(ids []string, id string) []string {
	out := ids[:0:0]
	for _, x := range ids {
		if x != id {
			out = append(out, x)
		}
	}
	return out
}

func (s *Store) workspaceRemoveSheet(c *ui.Context, k Ink, w, h float32) {
	wall, r := s.wall, s.wall.remove
	cancel := func() {
		if !r.busy {
			wall.remove = nil
		}
	}
	if c.Shortcut(0, ui.KeyEscape) {
		cancel()
		if wall.remove == nil {
			return
		}
	}
	width := min(float32(360), w-32)
	ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(105).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(cancel).Children(func() {
		ui.Column(c).Width(width).Padding(14).Gap(8).Background(k.Card).Border(2, k.Rule).Radius(4).Shadow(4, 4, 0, 0, k.Shadow).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label("Remove workspace").Children(func() {
			title := "REMOVE WORKSPACE?"
			if r.plan != nil {
				title = Caps(fmt.Sprintf("Remove \"%s\"?", r.plan.Name))
			}
			ui.Text(c, title).Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted).Wrap().Width(width - 28)
			if r.plan == nil {
				if r.problem == "" {
					ui.Text(c, "Looking at what is in it…").Font(Sans).FontSize(12).TextColor(k.Ink)
				}
			} else {
				for _, line := range append(removeLines(*r.plan, false, r.worktree), "This cannot be undone.") {
					ui.Text(c, line).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(k.Ink).Wrap().Width(width - 28)
				}
				offer := false
				for _, f := range r.plan.Forks {
					offer = offer || f.Removable
				}
				if offer {
					ui.Row(c).Gap(8).AlignItems(ui.Start).Label("Also remove the worktree and branch").OnClick(func() { r.worktree = !r.worktree }).Children(func() {
						mark := "☐"
						if r.worktree {
							mark = "☑"
						}
						ui.Text(c, mark).Font(Mono).FontSize(13).TextColor(k.Ink)
						ui.Text(c, "Also remove the worktree and branch. They hold nothing that is not kept elsewhere.").
							Font(Sans).FontSize(12).LineHeight(1.4).TextColor(k.Ink).Wrap().Width(width - 50)
					})
				}
			}
			if r.problem != "" {
				ui.Text(c, r.problem).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Width(width - 28)
			}
			ui.Row(c).FillWidth().Gap(6).Children(func() {
				workspaceSheetButton(c, k, "Cancel", false, r.busy, cancel)
				label := "Remove"
				if r.busy {
					label = "Removing…"
				}
				b := workspaceSheetButton(c, k, label, true, r.busy || r.plan == nil, func() { s.confirmRemoveWorkspace(wall, r) }).Grow(1)
				b.Background(k.Wait)
			})
		})
	})
}
