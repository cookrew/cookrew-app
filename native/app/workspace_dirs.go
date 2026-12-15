package app

import (
	"context"
	"fmt"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type workspaceDirs struct {
	id, brief, addPath string
	briefEdited, busy  bool
	problem            string
	backend            source.WorkspaceDirectories
	git                map[string]*source.GitInfo
}

func (s *Store) openWorkspaceDirectories(id string) {
	backend, ok := s.src.(source.WorkspaceDirectories)
	meta := s.wallWorkspace(id)
	if !ok || meta.ID == "" {
		return
	}
	s.closeWorkspaceWall()
	s.directories = &workspaceDirs{id: id, brief: meta.Brief, backend: backend}
}

func (s *Store) directoryAction(f *workspaceDirs, action func(context.Context) error, done func()) {
	if f.busy {
		return
	}
	f.busy, f.problem = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		err := action(ctx)
		list, listErr := s.src.Workspaces(ctx)
		state, stateErr := s.src.Workspace(ctx)
		s.update(func() {
			if s.directories != f || s.ctx.Err() != nil {
				return
			}
			if listErr == nil {
				s.listRev++
				s.applyList(list)
			}
			if stateErr == nil && !s.pending {
				s.stateRev++
				s.applyWorkspace(state)
			}
			f.busy = false
			if err != nil {
				f.problem = workspaceError(err)
				return
			}
			if done != nil {
				done()
			}
			if listErr != nil || stateErr != nil {
				f.problem = "Saved. Waiting for the workspace to refresh…"
			}
		})
	}()
}

func (s *Store) workspaceDirectoriesView(c *ui.Context, k Ink, w, h float32) {
	f := s.directories
	meta := s.wallWorkspace(f.id)
	closePanel := func() {
		if !f.busy {
			s.directories = nil
		}
	}
	if c.Shortcut(0, ui.KeyEscape) {
		closePanel()
		if s.directories == nil {
			return
		}
	}
	if !f.briefEdited {
		f.brief = meta.Brief
	}
	dirs := meta.Dirs
	if len(dirs) == 0 && meta.Dir != "" {
		dirs = []string{meta.Dir}
	}
	var terminals []Card
	if s.List.ActiveID == f.id && s.Workspace != nil {
		for _, card := range s.Workspace.Nodes {
			if card.Kind == "terminal" {
				terminals = append(terminals, card)
			}
		}
	}
	width := min(float32(620), w-32)
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(105).Background(k.Scrim).OnClick(closePanel).Children(func() {
		k.Panel(ui.Column(c).Width(width).MaxHeight(h-32).Padding(14).Gap(10).Radius(k.R(12)).Background(k.Card).Border(1, k.Hair2).
			Shadow(0, 14, 36, 0, k.shadow(k.Shadow)), "sheet").Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
				ui.Text(c, meta.Name+" · Directories").Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).SingleLine().Grow(1)
				workspaceSheetButton(c, k, "Close", false, f.busy, closePanel)
			})
			ui.Scroll(c).FillWidth().MaxHeight(max(100, h-154)).Children(func() {
				ui.Column(c).FillWidth().Gap(8).Children(func() {
					heading := func(text string) {
						ui.Text(c, text).Font(k.mono()).FontSize(10).LetterSpacing(k.track(.9)).TextColor(k.Muted)
					}
					input := func(key, label, placeholder string, v *string) ui.Element {
						return imeTextInputBase(c.Key(key), v).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).Grow(1).MinWidth(0).
							Height(34).Padding(0, 8).Font(k.mono()).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(k.R(4)).Disabled(f.busy)
					}
					heading("BRIEF")
					ui.Row(c).FillWidth().Gap(6).Children(func() {
						field := input("directory-brief", "Workspace brief", "One line about this project", &f.brief)
						if field.Changed() {
							f.briefEdited = true
						}
						save := func() {
							brief := strings.Join(strings.Fields(f.brief), " ")
							if brief == meta.Brief {
								return
							}
							s.directoryAction(f, func(ctx context.Context) error { return f.backend.SetWorkspaceBrief(ctx, f.id, brief) }, func() { f.briefEdited = false })
						}
						workspaceSheetButton(c, k, "Save brief", false, f.busy || f.brief == meta.Brief, save)
						if field.Submitted() {
							save()
						}
					})
					heading("WORKSPACE DIRECTORIES")
					for i, dir := range dirs {
						used := slices.ContainsFunc(terminals, func(card Card) bool { return card.Cwd == dir })
						ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
							if i == 0 {
								ui.Text(c, "★").Font(k.mono()).FontSize(15).TextColor(k.Seal).Width(34).TextAlign(ui.Center)
							} else {
								ui.Box(c).Size(34, 34).Radius(k.R(4)).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Label("Set primary: " + dir).
									Disabled(f.busy).OnClick(func() {
									s.directoryAction(f, func(ctx context.Context) error { return f.backend.SetPrimaryDir(ctx, f.id, dir) }, nil)
								}).
									Children(func() { ui.Text(c, "☆").Font(k.mono()).FontSize(15).TextColor(k.Ink) })
							}
							ui.Column(c).Grow(1).MinWidth(0).Children(func() {
								ui.Text(c, path.Base(dir)).Font(Sans).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine()
								ui.Text(c, dir).Font(k.mono()).FontSize(10).TextColor(k.Muted).SingleLine()
							})
							gitChip(c, k, s.directoryGit(f, dir), true) // DirectoryManager: onCream
							if i == 0 {
								heading("PRIMARY")
							}
							ui.Box(c).Size(34, 34).Radius(k.R(4)).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Label("Remove directory: " + dir).
								Disabled(f.busy || len(dirs) <= 1 || used).OnClick(func() {
								s.directoryAction(f, func(ctx context.Context) error { return f.backend.RemoveWorkspaceDir(ctx, f.id, dir) }, nil)
							}).
								Children(func() { ui.Text(c, "×").Font(k.mono()).FontSize(14).TextColor(k.Muted) })
						})
					}
					if s.PickWorkspaceFolder != nil {
						workspaceSheetButton(c, k, "Add directory…", false, f.busy, func() {
							s.directoryAction(f, func(ctx context.Context) error {
								picked, err := s.PickWorkspaceFolder()
								if err != nil || picked == "" {
									return err
								}
								return f.backend.AddWorkspaceDir(ctx, f.id, picked)
							}, nil)
						})
					} else {
						ui.Row(c).FillWidth().Gap(6).Children(func() {
							field := input("directory-add", "Directory path", "/absolute/path/on/host", &f.addPath)
							add := func() {
								path := strings.TrimSpace(f.addPath)
								if path == "" {
									return
								}
								s.directoryAction(f, func(ctx context.Context) error { return f.backend.AddWorkspaceDir(ctx, f.id, path) }, func() { f.addPath = "" })
							}
							workspaceSheetButton(c, k, "Add", false, f.busy || strings.TrimSpace(f.addPath) == "", add)
							if field.Submitted() {
								add()
							}
						})
					}
					if len(terminals) > 0 && len(dirs) > 0 {
						heading("TERMINAL WORKING DIRECTORIES")
						for _, card := range terminals {
							ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
								k.Glyph(c, "agent", k.Ink, 13)
								ui.Text(c, card.Name).Font(Sans).FontSize(13).TextColor(k.Ink).SingleLine().Grow(1).MinWidth(0)
								selected := card.Cwd
								if !slices.Contains(dirs, selected) {
									selected = dirs[0]
								}
								selectDir := ui.Select(c.Key("directory-terminal-"+card.ID), &selected, dirs).Width(min(245, width/2)).Label("Working directory for " + card.Name).Disabled(f.busy || len(dirs) <= 1)
								if selectDir.Changed() {
									s.directoryAction(f, func(ctx context.Context) error { return f.backend.SetTerminalDir(ctx, card.ID, selected) }, nil)
								}
							})
						}
					} else if s.List.ActiveID != f.id {
						ui.Text(c, "Switch to this workspace to set its terminals’ directories.").Font(Sans).FontSize(12).TextColor(k.Muted).Wrap().Width(width - 28)
					}
				})
			})
			if f.problem != "" {
				ui.Text(c, f.problem).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Width(width - 28)
			}
			ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, fmt.Sprintf("%s · %s", plural(len(dirs), "directory"), plural(len(terminals), "agent"))).Font(k.mono()).FontSize(10).TextColor(k.Muted).Grow(1)
				workspaceSheetButton(c, k, "Done", true, f.busy, closePanel)
			})
		})
	})
}
