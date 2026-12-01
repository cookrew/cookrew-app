package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type workspaceCreate struct {
	backend                        source.WorkspaceCreate
	ctx                            context.Context
	cancel                         context.CancelFunc
	cancelCheck                    context.CancelFunc
	name, dir, team                string
	templates                      []source.WorkspaceTemplate
	verdict                        source.WorkspaceCheck
	checked, chosen, busy, picking bool
	revision                       int
	problem                        string
}

func (s *Store) startWorkspaceCreate() {
	backend, ok := s.src.(source.WorkspaceCreate)
	if !ok || s.pending || s.creating != nil {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	f := &workspaceCreate{backend: backend, ctx: ctx, cancel: cancel}
	s.creating = f
	go func() {
		request, stop := context.WithTimeout(ctx, 10*time.Second)
		defer stop()
		answer, err := backend.CheckWorkspace(request, "", "")
		s.update(func() {
			if s.creating == f && !f.chosen && !f.busy && err == nil && answer.SuggestedDir != "" {
				f.dir = answer.SuggestedDir
				s.checkNewWorkspace(f)
			}
		})
	}()
	go func() {
		request, stop := context.WithTimeout(ctx, 10*time.Second)
		defer stop()
		teams, err := backend.WorkspaceTemplates(request)
		if err == nil {
			s.update(func() {
				if s.creating == f {
					f.templates = teams
				}
			})
		}
	}()
}

func (s *Store) checkNewWorkspace(f *workspaceCreate) {
	if f.cancelCheck != nil {
		f.cancelCheck()
	}
	f.checked, f.problem = false, ""
	f.revision++
	revision, name, dir := f.revision, f.name, f.dir
	ctx, cancel := context.WithTimeout(f.ctx, 10*time.Second)
	f.cancelCheck = cancel
	go func() {
		defer cancel()
		timer := time.NewTimer(200 * time.Millisecond)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		answer, err := f.backend.CheckWorkspace(ctx, name, dir)
		s.update(func() {
			if s.creating == f && f.revision == revision && !f.busy && err == nil {
				f.verdict, f.checked = answer, true
			}
		})
	}()
}

func workspaceError(err error) string {
	var httpErr *api.HTTPError
	if errors.As(err, &httpErr) {
		var body struct {
			Error string `json:"error"`
		}
		if json.Unmarshal([]byte(httpErr.Body), &body) == nil && body.Error != "" {
			return body.Error
		}
	}
	return err.Error()
}

func (s *Store) submitWorkspace(f *workspaceCreate) {
	name, dir, team := strings.TrimSpace(f.name), strings.TrimSpace(f.dir), f.team
	if f.busy || f.picking || name == "" || f.checked && !f.verdict.OK {
		return
	}
	f.busy, f.problem = true, ""
	s.stateRev++
	s.listRev++
	go func() {
		ctx, cancel := context.WithTimeout(f.ctx, 45*time.Second)
		defer cancel()
		data, err := f.backend.CreateWorkspace(ctx, name, dir, team)
		if err != nil {
			s.update(func() {
				if s.creating == f {
					f.busy, f.problem = false, workspaceError(err)
				}
			})
			return
		}
		var meta WorkspaceMeta
		decodeErr := json.Unmarshal(data, &meta)
		list, listErr := s.src.Workspaces(ctx)
		state, stateErr := s.src.Workspace(ctx)
		s.update(func() {
			if s.creating != f || f.ctx.Err() != nil {
				return
			}
			f.cancel()
			s.creating = nil
			s.closeWorkspaceWall()
			if listErr == nil {
				s.applyList(list)
			}
			if stateErr == nil {
				s.applyWorkspace(state)
			}
			s.open = meta.ID
			s.goStop(StopAgents)
			if decodeErr != nil || listErr != nil || stateErr != nil {
				s.Err = "Workspace created. Waiting for the workspace to load…"
			}
		})
	}()
}

func (s *Store) workspaceCreateSheet(c *ui.Context, k Ink, w, h float32) {
	f := s.creating
	closeSheet := func() {
		if !f.busy && !f.picking {
			f.cancel()
			s.creating = nil
		}
	}
	if c.Shortcut(0, ui.KeyEscape) {
		closeSheet()
		if s.creating == nil {
			return
		}
	}
	width := min(float32(360), w-32)
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(105).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(closeSheet).Children(func() {
		ui.Column(c).Width(width).MaxHeight(h-32).Padding(14).Gap(8).Background(k.Card).Border(2, k.Rule).Radius(4).
			Shadow(4, 4, 0, 0, k.Shadow).Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Children(func() {
			ui.Text(c, "NEW WORKSPACE").Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted)
			input := func(key, label, placeholder string, value *string) ui.Element {
				return ui.TextInputBase(c.Key(key), value).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).
					Height(34).Padding(0, 8).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(3).Disabled(f.busy)
			}
			name := input("workspace-new-name", "Workspace name", "workspace name", &f.name).FillWidth().AutoFocus()
			if name.Changed() {
				s.checkNewWorkspace(f)
			}
			submit := name.Submitted()
			ui.Row(c).FillWidth().Gap(6).Children(func() {
				folder := input("workspace-new-dir", "Folder path", "/path/to/folder", &f.dir).Grow(1).MinWidth(0)
				if folder.Changed() {
					f.chosen = true
					s.checkNewWorkspace(f)
				}
				submit = submit || folder.Submitted()
				if s.PickWorkspaceFolder != nil {
					workspaceSheetButton(c, k, "Choose…", false, f.busy || f.picking, func() {
						f.picking, f.chosen = true, true
						go func() {
							path, err := s.PickWorkspaceFolder()
							s.update(func() {
								if s.creating != f {
									return
								}
								f.picking = false
								if err != nil {
									f.problem = err.Error()
								} else if path != "" {
									f.dir = path
									s.checkNewWorkspace(f)
								}
							})
						}()
					})
				}
			})
			if len(f.templates) > 0 {
				ui.Text(c, "FROM TEMPLATE").Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted)
				ui.Scroll(c).FillWidth().MaxHeight(106).Children(func() {
					ui.Column(c).FillWidth().Gap(4).Children(func() {
						workspaceSheetButton(c, k, "Empty workspace", f.team == "", f.busy, func() { f.team = "" })
						for _, team := range f.templates {
							templateThumb(c, k, team)
							workspaceSheetButton(c, k, team.Name, team.Name == f.team, f.busy, func() {
								f.team = team.Name
								if strings.TrimSpace(f.name) == "" {
									f.name = team.Name
									s.checkNewWorkspace(f)
								}
							})
						}
					})
				})
			}
			if strings.TrimSpace(f.name) == "" {
				ui.Text(c, "Give it a name to create it.").Font(Sans).FontSize(12).TextColor(k.Muted)
			} else if f.checked {
				for _, note := range f.verdict.Notes {
					ui.Text(c, note).Font(Sans).FontSize(12).TextColor(k.Ink).Wrap().Width(width - 28)
				}
			}
			problem := f.problem
			if problem == "" && f.checked {
				problem = f.verdict.Reason
			}
			if problem != "" {
				ui.Text(c, problem).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Width(width - 28)
			}
			ui.Row(c).FillWidth().Gap(6).Children(func() {
				workspaceSheetButton(c, k, "Cancel", false, f.busy || f.picking, closeSheet)
				label := "Create"
				if f.team != "" {
					label = "Create from " + f.team
				}
				if f.busy {
					label = "Creating…"
				}
				workspaceSheetButton(c, k, label, true, f.busy || f.picking || strings.TrimSpace(f.name) == "" || f.checked && !f.verdict.OK, func() { s.submitWorkspace(f) }).Grow(1).MinWidth(0)
			})
			if submit {
				s.submitWorkspace(f)
			}
		})
	})
}

func workspaceSheetButton(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) ui.Element {
	bg, fg := k.Paper, k.Muted
	if primary {
		bg, fg = k.Ink, k.Card
	}
	button := ui.Box(c).Height(34).Padding(0, 10).AlignItems(ui.Center).Justify(ui.Center).Radius(3).Border(1, k.Rule).
		Background(bg).Label(label).Disabled(disabled).OnClick(click).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(fg).SingleLine()
	})
	if disabled {
		button.Opacity(.4)
	}
	return button
}
