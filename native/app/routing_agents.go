package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type routingAgents struct {
	rows   []routingAgent
	loaded bool
	said   string
	err    string
}

type routingAgent struct {
	ID          string
	Name        string
	Bin         string
	Version     *string
	Installed   bool
	SignedIn    *bool
	InDock      bool
	Command     string
	Note        *string
	InstallLine string
	LoginLine   *string
	MagpieAgent *string
}

func (s *Store) openRoutingAgents() {
	backend, ok := s.src.(source.RoutingAgents)
	if !ok {
		return
	}
	page := &routingAgents{}
	s.routing.agents = page
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		data, err := backend.RoutingAgentsPage(ctx)
		var rows []routingAgent
		if err == nil {
			err = json.Unmarshal(data, &rows)
		}
		s.update(func() {
			page.loaded, page.rows = true, rows
			if err != nil {
				page.err = workspaceError(err)
			}
		})
	}()
}

func (s *Store) routingAgentsPanel(c *ui.Context, k Ink, w, h float32) {
	r := s.routing
	page := r.agents
	closePage := func() { r.agents = nil }
	if c.Shortcut(0, ui.KeyEscape) {
		closePage()
		return
	}
	pw := min(float32(1080), w-36)
	inner := pw - 32
	// .cr-routing is inset: 0: the scrim covers the header too, and the panel hangs
	// 18 in from the window's top edge.
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(104).Padding(18).
		Background(ui.RGB(45, 42, 32).Alpha(.28)).OnClick(closePage).Children(func() {
		ui.Scroll(c).Width(pw).MaxHeight(h-36).Background(k.Card).Border(2, k.Rule).Shadow(6, 6, 0, 0, k.shadow(routeAmber)).
			AlignSelf(ui.Center).OnClick(func() {}).Label("Agents").Children(func() {
			ui.Column(c).Width(pw - 4).Padding(14).Gap(8).Children(func() {
				ui.Row(c).Width(inner).Gap(10).AlignItems(ui.Center).Children(func() {
					ui.Text(c, "▤ AGENTS").Font(Mono).FontSize(11).LetterSpacing(1.3).TextColor(k.Ink).Grow(1)
					routeBtn(c, k, "✕", false, false, closePage).Label("Close agents")
				})
				if !page.loaded {
					routeEmpty(c, k, "READING AGENTS…", "one moment", inner)
				}
				if page.err != "" {
					routeBad(c, k, page.err, inner)
				}
				if page.said != "" {
					ui.Text(c, page.said).Font(Sans).FontSize(11.5).TextColor(k.Muted).Width(inner).Wrap()
				}
				for _, row := range page.rows {
					s.routingAgentRow(c, k, inner, page, row)
				}
			})
		})
	})
}

func (s *Store) routingAgentRow(c *ui.Context, k Ink, w float32, page *routingAgents, row routingAgent) {
	ui.Column(c).Width(w).Padding(8, 10).Gap(4).Background(k.Paper).Border(2, k.Rule).Children(func() {
		// .cr-agents-head: the name, its binary and version, a spacer, the state chips.
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Wrap().Children(func() {
			ui.Text(c, row.Name).Font(Mono).FontSize(11).LetterSpacing(1.1).TextColor(k.Ink).NoWrap()
			ui.Text(c, row.Bin).Font(Mono).FontSize(11).TextColor(k.Ink).Opacity(.75).NoWrap()
			if row.Version != nil {
				ui.Text(c, "v"+*row.Version).Font(Mono).FontSize(11).TextColor(k.Ink).Opacity(.75).NoWrap()
			}
			// .cr-agents-head has no .sp rule: the chips sit right after the version.
			if row.Installed {
				routeChip(c, k, "INSTALLED", "on")
			} else {
				routeChip(c, k, "MISSING", "off")
			}
			if row.Installed && row.SignedIn != nil {
				if *row.SignedIn {
					routeChip(c, k, "SIGNED IN", "on")
				} else {
					routeChip(c, k, "NOT SIGNED IN", "off")
				}
			}
			if row.InDock {
				routeChip(c, k, "IN DOCK", "")
			}
		})
		ui.Text(c, row.Command).Font(Mono).FontSize(11.5).TextColor(k.Ink).Width(w - 24).Wrap()
		if row.Note != nil {
			ui.Text(c, *row.Note).Font(Sans).FontSize(11.5).TextColor(k.Ink).Opacity(.8).Width(w - 24).Wrap()
		}
		ui.Row(c).Gap(6).Margin(2, 0, 0, 0).Children(func() {
			run := func(label, line string) {
				routeBtn(c, k, label, false, s.setupRun != nil && s.setupRun.running, func() {
					s.routing.agents = nil
					s.routing.setupFolded = false
					s.runSetupLine(line)
				})
			}
			if !row.Installed && row.InstallLine != "" {
				run("Install", row.InstallLine)
			}
			if row.Installed && row.SignedIn != nil && !*row.SignedIn && row.LoginLine != nil {
				run("Sign in", *row.LoginLine)
			}
			// Magpie's own page opens on the machine: offered where the person sits at it.
			if backend, here := s.src.(source.AgentMagpie); here && row.MagpieAgent != nil {
				routeBtn(c, k, "Magpie", false, false, func() {
					go func() {
						ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
						defer cancel()
						err := backend.OpenAgentMagpie(ctx, row.ID)
						s.update(func() {
							page.said = "Opened Magpie · " + row.Name
							if err != nil {
								page.said = workspaceError(err)
							}
						})
					}()
				})
			}
		})
	})
}
