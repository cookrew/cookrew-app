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
	s.beginArrival(nowMilli()) // workspace-arrival.ts: hold the create's burst
	s.stateRev++
	s.listRev++
	go func() {
		ctx, cancel := context.WithTimeout(f.ctx, 45*time.Second)
		defer cancel()
		data, err := f.backend.CreateWorkspace(ctx, name, dir, team)
		if err != nil {
			s.update(func() {
				s.endArrival()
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
			said := meta.Name
			if said == "" {
				said = name
			}
			s.announce(said+" is ready", "Press ＋ and describe the first task. Agents work in its folder.", nowMilli())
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
		// NewSheet.tsx in the ink (.cr-ws-new.cr-new-sheet): the card, its hairline (inset,
		// so 13 in for the CSS 1 + 12), radius 12, the lift; its parts 10 apart.
		ui.Column(c).Width(width).MaxHeight(h-32).Padding(13).Gap(10).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Radius(k.R(12)).
			Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Children(func() {
			ui.Text(c, "NEW WORKSPACE").Font(Mono).FontSize(11).LetterSpacing(1.1).TextColor(k.Ink).Height(14)
			input := func(key, label, placeholder string, value *string) ui.Element {
				return imeTextInputBase(c.Key(key), value).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).
					Height(30).Padding(0, 9).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Radius(k.R(3)).Disabled(f.busy)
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
				s.p7TemplateGrid(c, k, f, width-26)
			}
			if strings.TrimSpace(f.name) == "" {
				// .cr-ws-say.quiet: the soft ink at .7.
				ui.Text(c, "Give it a name to create it.").Font(Sans).FontSize(12).LineHeight(1.4).TextColor(k.InkSoft).Opacity(.7)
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
			// .cr-ws-new-foot: CANCEL on the hairline, CREATE in gold (at .55 while it cannot).
			ui.Row(c).FillWidth().Gap(8).Children(func() {
				p7SheetFootButton(c, k, "Cancel", false, f.busy || f.picking, closeSheet)
				label := "Create"
				if f.team != "" {
					label = "Create from " + f.team
				}
				if f.busy {
					label = "Creating…"
				}
				p7SheetFootButton(c, k, label, true, f.busy || f.picking || strings.TrimSpace(f.name) == "" || f.checked && !f.verdict.OK, func() { s.submitWorkspace(f) }).Grow(1).MinWidth(0)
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
	button := ui.Box(c).Height(34).Padding(0, 10).AlignItems(ui.Center).Justify(ui.Center).Radius(k.R(3)).Border(1, k.Rule).
		Background(bg).Label(label).Disabled(disabled).OnClick(click).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(fg).SingleLine()
	})
	if disabled {
		button.Opacity(.4)
	}
	return button
}
