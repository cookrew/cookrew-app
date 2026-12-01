package app

import (
	"context"
	"fmt"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func (s *Store) openLane(id string) {
	src, ok := s.src.(source.Lanes)
	card := s.itemCard(id)
	if !ok || card == nil || card.Cwd == "" || card.Kind != "terminal" {
		return
	}
	p := s.openDetails(card.Name + " · Lane")
	dir, name, auto := card.Cwd, "", card.LaneAutoLand
	answer := card.LaneLast
	var lanes []source.LaneInfo
	loading := true
	refresh := func() {
		loading = true
		detailRead(s, p, func(ctx context.Context) ([]source.LaneInfo, error) { return src.ListLanes(ctx, dir) }, func(result []source.LaneInfo) { lanes, loading = result, false })
	}
	p.body = func(c *ui.Context, k Ink) {
		if loading {
			boardLine(c, k, "Reading the repo…", "", nil)
			return
		}
		if len(lanes) == 0 {
			if p.err == "" {
				boardLine(c, k, "This folder has no Git repository", "", nil)
			}
			return
		}
		var mine, shared *source.LaneInfo
		for i := range lanes {
			l := &lanes[i]
			if l.IsMain {
				shared = l
			}
			if l.Path == dir || strings.HasPrefix(dir, strings.TrimRight(l.Path, "/")+"/") {
				if mine == nil || len(l.Path) > len(mine.Path) {
					mine = l
				}
			}
		}
		if mine == nil || mine.IsMain {
			caption := "In the shared tree"
			if shared != nil && shared.Branch != "" {
				caption += " on " + shared.Branch
			}
			boardLine(c, k, caption, "Open a worktree and branch for this agent.", nil)
			in := ui.TextInputBase(c.Key("lane-name"), &name).AutoFocus().FillWidth().Height(32).Padding(0, 8).Label("Lane name").Placeholder("Lane name").Disabled(p.busy).Border(1, k.Rule).TextColor(k.Ink)
			open := func() {
				trimmed := strings.TrimSpace(name)
				if trimmed == "" {
					return
				}
				detailAction(s, p, func(ctx context.Context) (struct{}, error) { return struct{}{}, src.OpenLane(ctx, id, trimmed) }, func(struct{}) { s.closeDetails() })
			}
			workspaceSheetButton(c, k, "Open lane", true, p.busy || strings.TrimSpace(name) == "", open)
			if in.Submitted() {
				open()
			}
		} else {
			caption := fmt.Sprintf("%d unlanded · %d behind", mine.Ahead, mine.Behind)
			if mine.Dirty {
				caption += " · uncommitted"
			}
			if len(mine.Conflicts) > 0 {
				caption += " · conflicts: " + strings.Join(mine.Conflicts, ", ")
			}
			branch := mine.Branch
			if branch == "" {
				branch = "Detached"
			}
			boardLine(c, k, branch+" → "+mine.Base, caption, nil)
			ui.Row(c).Gap(6).Children(func() {
				for i, label := range []string{"Land", "Land & close"} {
					closeLane := i == 1
					workspaceSheetButton(c, k, label, i == 0, p.busy || mine.Ahead == 0, func() {
						detailAction(s, p, func(ctx context.Context) (source.LandResult, error) { return src.LandLane(ctx, id, closeLane) }, func(result source.LandResult) {
							answer = &result
							if result.OK && closeLane {
								s.closeDetails()
								return
							}
							refresh()
						})
					})
				}
				workspaceSheetButton(c, k, "Close lane", false, p.busy, func() {
					detailAction(s, p, func(ctx context.Context) (struct{}, error) { return struct{}{}, src.CloseLane(ctx, id) }, func(struct{}) { s.closeDetails() })
				})
			})
			label := "Auto-land: off"
			if auto {
				label = "Auto-land: on"
			}
			workspaceSheetButton(c, k, label, false, p.busy, func() {
				next := !auto
				detailAction(s, p, func(ctx context.Context) (struct{}, error) { return struct{}{}, src.AutoLand(ctx, id, next) }, func(struct{}) { auto = next })
			})
		}
		if answer != nil {
			boardLine(c, k, landMessage(*answer), "", nil)
		}
	}
	refresh()
}

func landMessage(a source.LandResult) string {
	if a.OK {
		message := fmt.Sprintf("Landed %d commits → %s", a.Commits, a.Landed)
		if a.Closed {
			message += " · Lane closed"
		}
		if a.Gate != nil {
			message += " · Gate: " + *a.Gate
		}
		return message
	}
	labels := map[string]string{"dirty": "Uncommitted changes in the lane", "conflict": "Resolve lane conflicts, commit, then land again", "main-dirty": "The shared tree has uncommitted changes", "main-branch": "The shared tree is on a different branch", "gate": "The landing gate failed", "nothing": "No commits to land", "not-a-lane": "This agent has no lane"}
	message := labels[a.Reason]
	if message == "" {
		message = "Landing refused"
	}
	for _, detail := range []string{a.Detail, strings.Join(a.Files, ", ")} {
		if detail != "" {
			message += " · " + detail
		}
	}
	return message
}
