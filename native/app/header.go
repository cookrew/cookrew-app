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
	// A guest machine's own title line is the window's (guest.css · body.cr-guest .cr-header).
	if s.p6.guestIn {
		steadyGap(c)
		return
	}
	if w <= p6NarrowW {
		s.p6PhoneHeader(c, k, w)
		return
	}
	s.p6.headerH = HeaderH
	// On Windows the bar is the window's title bar, its buttons over the right end (p7_win_caption.go).
	room := s.p7Bar()
	head := ui.Box(c).Size(w, HeaderH).Background(k.Paper)
	if room > 0 {
		// The drag region: presses on what is not a control move the window, and a
		// secondary one opens the window's system menu, as on a title bar.
		head.DragWindow().HandleInput(func(ev ui.InputEvent) bool {
			if ev.Kind != ui.InputPointerDown || ev.Button != 1 || s.WinChrome == nil || s.WinChrome.SystemMenu == nil {
				return false
			}
			s.WinChrome.SystemMenu(ev.X, ev.Y)
			return true
		})
	}
	head.Children(func() {
		ui.Box(c).Absolute().Left(0).Right(0).Bottom(0).Height(1).Background(k.Hair2)
		s.p7BarMark(c, k)

		// The route: a step for the device, a "/", a step for the workspace.
		At(ui.Row(c).Height(28).AlignItems(ui.Center).Children(func() {
			// A <button>'s own text colour: black by day, the ink at night.
			btn := ui.RGB(0, 0, 0)
			if k.Dark {
				btn = k.Ink
			}
			if in := s.p7Inside; in != nil {
				s.p7RemoteRouteSteps(c, k, in, btn)
				return
			}
			ui.Row(c).Height(23).Padding(0, 8).Gap(6).AlignItems(ui.Center).
				Background(k.Card).Radius(6).Border(1, k.Hair2).Children(func() {
				// The phone's or the console's path, worn as a dot on the device step (HeaderRoute · PathDot).
				if s.PathRelayed {
					p7PathDot(c, k, s.pathView())
				} else {
					steadyGap(c)
				}
				ui.Icon(c, IconOf("device")).Size(13, 13).TextColor(btn)
				ui.Text(c, s.machineName()).Font("Arial, Helvetica, sans-serif").FontSize(13.333).TextColor(btn).NoWrap()
			}).Key("route-device").OnClick(func() { s.goStop(StopDevices) })
			if ws := s.routeWorkspace(); ws != nil {
				ui.Text(c, "/").Font(Serif).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
				agent, _ := s.fullAgent()
				wsStep := ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Radius(6).Children(func() {
					ui.Text(c, iconOf(ws)).FontSize(12).Width(15.1).NoWrap() // .cr-route-emoji: 12px, 15.1 wide
					ui.Text(c, ws.Name).Font(Serif).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.Ink).NoWrap()
				}).Key("route-workspace").OnClick(func() { s.goStop(StopWorkspaces) })
				// .cr-route-btn in the ink: always its 1px edge, drawn only while current.
				if agent == nil {
					wsStep.Background(k.Paper2).Border(1, k.Hair2)
				} else {
					wsStep.Border(1, ui.Color{})
					// The agent in full is where the route ends (Header.tsx · cr-route-agent).
					ui.Text(c, "/").Font(Serif).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
					ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(k.Card).Radius(6).Border(1, k.Hair2).Children(func() {
						Glyph(c, "agent", k.Ink, 13)
						ui.Text(c, agent.Name).Font(Serif).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.Ink).NoWrap()
					}).Key("route-agent")
				}
			}
		}), 48, 10)

		// Right: the board search, the account and More.
		searchRight := 54 + room
		if _, ok := s.src.(source.AccountReader); ok {
			searchRight = 90 + room
			if s.isCompanion() {
				s.p7CompanionAvatar(c, k, 54+room) // no owner surface here: the companion's
			} else {
				s.accountAvatarButtonAt(c, k, 54+room)
			}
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
		moreBg := k.Card
		if s.moreOpen {
			moreBg = k.GoldSoft
		}
		ui.Box(c).Absolute().Right(16+room).Top(10).Size(30, 28).Background(moreBg).Radius(6).Border(1, k.Rule).Children(func() {
			At(ui.Icon(c, IconOf("more")).Size(14, 14).TextColor(k.Ink), 7, 6)
			s.moreUpdateDot(c, k)
		}).Label(s.moreButtonLabel()).OnClick(func() {
			if s.wall != nil {
				s.closeWorkspaceWall()
			} else if s.moreOpen {
				s.moreOpen = false
			} else {
				s.openMore()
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

// routeWorkspace is WorkspaceSwitcher.tsx · useActiveWorkspace for the route:
// the workspace in front, or — before the fleet has said — the loaded one's
// name under the 🗂, as the renderer falls back to the workspace state.
func (s *Store) routeWorkspace() *FleetWorkspace {
	if ws := s.frontWorkspace(); ws != nil {
		return ws
	}
	if s.Workspace != nil && s.Workspace.Name != "" {
		return &FleetWorkspace{Name: s.Workspace.Name}
	}
	return nil
}

// p7RemoteRoute is HeaderRoute.tsx · RemoteRoute.
type p7RemoteRoute struct {
	device, workspace, agent string // "" for a step the guest has not named
}

// p7RemoteRouteSteps is the route inside another machine (.cr-route-remote):
// that machine where this one's name was, then its workspace and agent as its
// own app names them, every label in the seal's text colour.
func (s *Store) p7RemoteRouteSteps(c *ui.Context, k Ink, in *p7RemoteRoute, btn ui.Color) {
	command := func(kind string) func() {
		return func() {
			if s.p7GuestCommand != nil {
				s.p7GuestCommand(kind)
			}
		}
	}
	ui.Row(c).Height(23).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(k.Card).Radius(6).Border(1, k.Hair2).
		Key("route-device").Label(in.device + ": its workspaces, and again every device").OnClick(command("device")).Children(func() {
		if s.PathRelayed {
			p7PathDot(c, k, s.pathView())
		} else {
			steadyGap(c)
		}
		ui.Icon(c, IconOf("device")).Size(13, 13).TextColor(btn)
		ui.Text(c, in.device).Font("Arial, Helvetica, sans-serif").FontSize(13.333).TextColor(k.SealText).NoWrap()
	})
	if in.workspace == "" {
		steadyGap(c)
		steadyGap(c)
	} else {
		ui.Text(c, "/").Font(Serif).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
		ws := ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Radius(6).Key("route-workspace").
			Label("back to the workspace").OnClick(command("workspace")).Children(func() {
			ui.Text(c, "🗂").FontSize(12).Width(15.1).NoWrap()
			ui.Text(c, in.workspace).Font(Serif).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.SealText).NoWrap()
		})
		if in.agent == "" {
			ws.Background(k.Paper2).Border(1, k.Hair2) // aria-current: here
		} else {
			ws.Border(1, ui.Color{})
		}
	}
	if in.agent == "" {
		steadyGap(c)
		steadyGap(c)
		return
	}
	ui.Text(c, "/").Font(Serif).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
	ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(k.Card).Radius(6).Border(1, k.Hair2).
		Key("route-agent").Label(in.agent).Children(func() {
		Glyph(c, "agent", k.Ink, 13)
		ui.Text(c, in.agent).Font(Serif).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.SealText).NoWrap()
	})
}
