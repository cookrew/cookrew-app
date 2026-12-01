package app

import (
	"fmt"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// HeaderH is the top bar's height (header.css · .cr-header, its rule included).
const HeaderH = 49

// header is src/renderer/src/Header.tsx at rest: the Co, the route (this
// machine / the workspace in front), the board search and the More button.
func (s *Store) header(c *ui.Context, k Ink, w float32) {
	ui.Box(c).Size(w, HeaderH).Background(k.Paper).Children(func() {
		ui.Box(c).Absolute().Left(0).Right(0).Bottom(0).Height(1).Background(k.Hair2)
		At(ui.Icon(c, IconOf("mark")).Size(20, 25).TextColor(k.Ink), 16, 11.5)

		// The route: a step for the device, a "/", a step for the workspace.
		At(ui.Row(c).Height(28).AlignItems(ui.Center).Children(func() {
			// A <button>'s own text colour: black by day, the ink at night.
			btn := ui.RGB(0, 0, 0)
			if k.Dark {
				btn = k.Ink
			}
			ui.Row(c).Height(23).Padding(0, 9).Gap(6).AlignItems(ui.Center).
				Background(k.Card).Radius(6).Border(1, k.Hair2).Children(func() {
				ui.Icon(c, IconOf("device")).Size(13, 13).TextColor(btn)
				ui.Text(c, s.machineName()).Font("Arial, Helvetica, sans-serif").FontSize(13.333).TextColor(btn).NoWrap()
			}).Key("route-device").OnClick(func() { s.goStop(StopDevices) })
			if ws := s.frontWorkspace(); ws != nil {
				ui.Text(c, "/").Font(Serif).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
				agent, _ := s.fullAgent()
				wsStep := ui.Row(c).Height(28).Padding(0, 9).Gap(6).AlignItems(ui.Center).Radius(6).Children(func() {
					ui.Text(c, iconOf(ws)).FontSize(12)
					ui.Text(c, ws.Name).Font(Serif).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.Ink).NoWrap()
				}).Key("route-workspace").OnClick(func() { s.goStop(StopWorkspaces) })
				if agent == nil {
					wsStep.Background(k.Paper2).Border(1, k.Hair2)
				} else {
					// The agent in full is where the route ends (Header.tsx · cr-route-agent).
					ui.Text(c, "/").Font(Serif).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
					ui.Row(c).Height(28).Padding(0, 9).Gap(6).AlignItems(ui.Center).Background(k.Card).Radius(6).Border(1, k.Hair2).Children(func() {
						Glyph(c, "agent", k.Ink, 13)
						ui.Text(c, agent.Name).Font(Serif).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.Ink).NoWrap()
					}).Key("route-agent")
				}
			}
		}), 48, 10)

		// Right: the board search, the account and More.
		searchRight := float32(54)
		if _, ok := s.src.(source.AccountReader); ok {
			searchRight = 90
			s.accountAvatarButton(c, k)
		}
		ui.Row(c).Absolute().Right(searchRight).Top(10).Size(210, 28).Padding(0, 6, 0, 8).Gap(6).AlignItems(ui.Center).
			Background(k.Card).Radius(6).Border(1, k.Rule).Label("Search the board").OnClick(s.openBoard).Children(func() {
			ui.Icon(c, IconOf("search")).Size(14, 14).TextColor(k.Muted)
			ui.Box(c).Size(128, 26).Clip().Children(func() {
				ui.Text(c, "Search agents, browsers, notes").Font(Serif).FontSize(14).Italic().TextColor(k.Muted).NoWrap().MarginY(4)
			})
			ui.Spacer(c)
			if n := s.needsYouHere(); n > 0 {
				ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(10).FontWeight(700).TextColor(k.Card).
					Size(16, 16).TextAlign(ui.Center).LineHeight(1.6).Background(k.Wait).Radius(8)
			}
			ui.Text(c, "/").Font(Mono).FontSize(10).TextColor(k.Muted).Size(18, 17).TextAlign(ui.Center).
				LineHeight(1.6).Background(k.Paper2).Radius(3).Border(1, k.Hair2)
		})
		ui.Box(c).Absolute().Right(16).Top(10).Size(30, 28).Background(k.Card).Radius(6).Border(1, k.Rule).Children(func() {
			At(ui.Icon(c, IconOf("more")).Size(14, 14).TextColor(k.Ink), 7, 6)
		}).Label("More").OnClick(func() {
			if s.wall != nil {
				s.closeWorkspaceWall()
			} else {
				s.moreOpen = !s.moreOpen
			}
		})
	})
}

func (s *Store) workspaceMoreMenu(c *ui.Context, k Ink, w, h float32) {
	if c.Shortcut(0, ui.KeyEscape) {
		s.moreOpen = false
		return
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(100).OnClick(func() { s.moreOpen = false }).Children(func() {
		ui.Column(c).Absolute().Top(44).Right(16).Width(min(250, w-32)).Padding(4).Background(k.Card).Border(2, k.Rule).
			Shadow(4, 4, 0, 0, k.Shadow).OnClick(func() {}).Children(func() {
			s.fullMoreRows(c, k, w)
			s.remoteSwitchRow(c, k)
			if _, ok := s.src.(source.UseDesk); ok {
				ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(9).AlignItems(ui.Center).Label("Share a window…").OnClick(func() {
					s.moreOpen = false
					s.openSourcePicker("", false)
				}).Children(func() {
					ui.Text(c, "▣").Font(Mono).FontSize(13).TextColor(k.Ink)
					ui.Text(c, "SHARE A WINDOW…").Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(k.Ink)
				})
			}
			ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(9).AlignItems(ui.Center).Label("Workspaces…").OnClick(s.openWorkspaceWall).Children(func() {
				Glyph(c, "browsers", k.Ink, 13)
				ui.Text(c, "WORKSPACES…").Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(k.Ink)
			})
			// HeaderMore.tsx · Skin: the picker (skin_sheet.go), after Workspaces…, as in the renderer's ⋯.
			ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(9).AlignItems(ui.Center).Label("Skin: " + skinOf(s.skinWorn()).Name + "…").
				Tooltip("The whole app's look, for every Mac and phone on your account").OnClick(s.showSkinSheet).Children(func() {
				CrGlyph(c, "skin", k.Ink, 13)
				ui.Text(c, Caps("Skin: "+skinOf(s.skinWorn()).Name+"…")).Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(k.Ink)
			})
			ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(8).AlignItems(ui.Center).Label("Connection").OnClick(s.openConnection).Children(func() {
				s.pathBadge(c, k)
				ui.Text(c, "Connection").Font(Serif).FontSize(13).TextColor(k.Ink)
			})
			if _, ok := s.src.(source.Metrics); ok {
				ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(8).AlignItems(ui.Center).Label("Activity…").OnClick(s.openMetrics).Children(func() {
					Glyph(c, "notes", k.Ink, 13)
					ui.Text(c, "ACTIVITY…").Font(Mono).FontSize(10).TextColor(k.Ink)
				})
			}
			if _, ok := s.src.(source.LaunchSettings); ok {
				ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(9).AlignItems(ui.Center).Label("Launch settings").OnClick(s.openLaunchSettings).Children(func() {
					ui.Text(c, ">_").Font(Mono).FontSize(11).TextColor(k.Ink)
					ui.Text(c, "LAUNCH SETTINGS").Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(k.Ink)
				})
			}
			s.teamMoreRows(c, k)
			if _, ok := s.src.(source.Routing); ok {
				ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(9).AlignItems(ui.Center).Label("Routing").OnClick(s.openRouting).Children(func() {
					ui.Text(c, "⇄").Font(Mono).FontSize(13).TextColor(k.Ink)
					ui.Text(c, "ROUTING").Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(k.Ink)
				})
			}
		})
	})
}

func iconOf(ws *FleetWorkspace) string {
	if ws.Icon != nil && *ws.Icon != "" {
		return *ws.Icon
	}
	return "🗂"
}
