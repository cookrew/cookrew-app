package app

import (
	"fmt"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// HeaderH is the top bar's height (header.css · .cr-header, its rule included).
const HeaderH = 49

// header is src/renderer/src/Header.tsx at rest: the brand, the route (this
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
	// The MACHINE bar: the square theme's top is the status line's black, its one focus yellow.
	barBG, barInk, fieldBG, fieldEdge, deviceEdge := k.Frame(), k.Ink, k.Card, k.Rule, k.Hair2
	activeBG, activeInk, agentBG, agentInk := k.Paper2, k.Ink, k.Card, k.Ink
	if k.machineBar() {
		barBG, barInk, fieldBG, fieldEdge, deviceEdge = k.Paper2, k.Ink, k.Card, k.Rule, k.Rule
		lit, words, _ := k.litBlock()
		activeBG, activeInk, agentBG, agentInk = lit, words, lit, words
	}
	// On Windows the bar is the window's title bar, its buttons over the right end (p7_win_caption.go);
	// on a Mac too, the traffic lights over its left end, and what the bar draws starts after them
	// (styles.css · .cr-header: 88 in with the lights, 16 without).
	room := s.p7Bar()
	lead := s.barLead(c)
	head := ui.Box(c).Size(w, HeaderH).Background(barBG)
	if lead > 0 {
		head.DragWindow()
	}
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
		brandWidth := s.p7BarMark(c, lead, w >= 940)

		// The search stands at the right; the route has the room up to it, and its last step is what gives.
		searchRight := 54 + room
		if _, ok := s.src.(source.AccountReader); ok && s.ConsoleAccount == nil {
			searchRight = 90 + room
		}
		searchW := float32(headSearchW)
		if k.sorbet != nil && w >= headSearchWideFrom {
			searchW = headSearchWide
		}
		routeX := 28 + float32(lead) + float32(brandWidth)

		// The route: a step for the device, a "/", a step for the workspace.
		At(ui.Row(c).Height(28).MaxWidth(max(60, w-float32(searchRight)-searchW-12-routeX)).AlignItems(ui.Center).Children(func() {
			// A <button>'s own text colour: black by day, the ink at night.
			btn := ui.RGB(0, 0, 0)
			if k.Dark {
				btn = k.Ink
			}
			if k.machineBar() {
				btn = barInk
			}
			if in := s.p7Inside; in != nil {
				s.p7RemoteRouteSteps(c, k, in, btn)
				return
			}
			tapFeel(ui.Row(c).Height(23).Padding(0, 8).Gap(6).AlignItems(ui.Center).
				Background(fieldBG).Radius(k.R(6)).Border(1, deviceEdge).Children(func() {
				// The phone's or the console's path, worn as a dot on the device step (HeaderRoute · PathDot).
				if s.PathRelayed {
					p7PathDot(c, k, s.pathView())
				} else {
					steadyGap(c)
				}
				k.Glyph(c, "device", btn, 13)
				ui.Text(c, s.machineName()).Font("Arial, Helvetica, sans-serif").FontSize(13.333).TextColor(btn).NoWrap()
			}).Key("route-device").OnClick(func() { s.goStop(StopDevices) }), k.Ink, k.R(6))
			if ws := s.routeWorkspace(); ws != nil {
				sep := k.Dim
				if k.machineBar() {
					sep = k.Rule
				}
				ui.Text(c, "/").Font(k.face()).FontSize(14).TextColor(sep).Width(16.5).TextAlign(ui.Center)
				agent, _ := s.fullAgent()
				current := agent == nil
				wsInk := k.Ink
				if k.machineBar() {
					wsInk = barInk
					if current {
						wsInk = activeInk
					}
				}
				wsStep := tapFeel(ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Radius(k.R(6)).Children(func() {
					ui.Text(c, iconOf(ws)).FontSize(12).Width(15.1).NoWrap() // .cr-route-emoji: 12px, 15.1 wide
					ui.Text(c, ws.Name).Font(k.face()).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(wsInk).NoWrap()
				}).Key("route-workspace").OnClick(func() { s.goStop(StopWorkspaces) }), k.Ink, k.R(6))
				// .cr-route-btn in the ink: always its 1px edge, drawn only while current.
				if current {
					wsStep.Background(activeBG).Border(1, fieldEdge)
				} else {
					wsStep.Border(1, ui.Color{})
					// The agent in full is where the route ends (Header.tsx · cr-route-agent).
					ui.Text(c, "/").Font(k.face()).FontSize(14).TextColor(sep).Width(16.5).TextAlign(ui.Center)
					ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(agentBG).Radius(k.R(6)).Border(1, k.Hair2).Shrink(1).MinWidth(0).Children(func() {
						k.Glyph(c, "agent", agentInk, 13)
						ui.Text(c, agent.Name).Font(k.face()).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(agentInk).SingleLine().Shrink(1).MinWidth(0)
					}).Key("route-agent").Tooltip(agent.Name)
				}
			}
		}), 28+float64(lead+brandWidth), 10)

		// Right: the board search, the account and More.
		if s.ConsoleAccount != nil {
			// A console's bar: the account's avatar stands where More was and opens the one
			// menu, the account's rows over More's (phone_home.go · consoleAvatar).
			s.consoleAvatar(c, k, 16+room, 10)
		} else if _, ok := s.src.(source.AccountReader); ok {
			if s.isCompanion() {
				s.p7CompanionAvatar(c, k, 54+room) // no owner surface here: the companion's
			} else {
				s.accountAvatarButtonAt(c, k, 54+room)
			}
		}
		tapFeel(ui.Row(c).Absolute().Right(searchRight).Top(10).Size(searchW, 28).Padding(0, 6, 0, 8).Gap(6).AlignItems(ui.Center).
			Background(fieldBG).Radius(k.R(6)).Border(1, fieldEdge).Label("Search the board").OnClick(s.openBoard), k.Ink, k.R(6)).Children(func() {
			fieldInk := k.Muted
			if k.machineBar() {
				fieldInk = k.Monitor().Muted
			}
			k.Glyph(c, "search", fieldInk, 14)
			hintW := searchW - 82 // its glyph, the count and the / key take the rest
			ui.Box(c).Size(hintW, 26).Clip().Children(func() {
				// Whole words: a narrower box says less, never a word cut short.
				hint := firstThatFits(searchHints, hintW, func(t string) float32 {
					wide, _ := c.MeasureText(0, ui.Span{Text: t, Font: k.face(), Size: 14, Italic: true})
					return wide + 2
				})
				ui.Text(c, hint).Font(k.face()).FontSize(14).Italic().TextColor(fieldInk).SingleLine().MaxWidth(hintW).MarginY(4)
			})
			ui.Spacer(c)
			if n := s.needsYouHere(); n > 0 {
				ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(10).FontWeight(700).TextColor(k.OnWait).
					Size(16, 16).TextAlign(ui.Center).LineHeight(1.6).Background(k.WaitFill).Radius(k.R(8))
			}
			ui.Text(c, "/").Font(Mono).FontSize(10).TextColor(k.Muted).Size(18, 17).TextAlign(ui.Center).
				LineHeight(1.6).Background(k.Paper2).Radius(k.R(3)).Border(1, k.Hair2)
		})
		if s.ConsoleAccount != nil {
			return
		}
		moreBg, moreInk := k.Card, k.Ink
		if k.machineBar() {
			moreBg, moreInk = k.stripBG(), barInk
		}
		if s.moreOpen {
			moreBg = k.GoldSoft
			if k.machineBar() {
				moreBg, moreInk, _ = k.litBlock()
			}
		}
		if k.machineBar() && !s.moreOpen {
			moreBg = k.Paper2
		}
		tapFeel(ui.Box(c).Absolute().Right(16+room).Top(10).Size(30, 28).Background(moreBg).Radius(k.R(6)).Border(1, k.Rule).Children(func() {
			At(k.Glyph(c, "more", moreInk, 14), 7, 6)
			s.moreUpdateDot(c, k)
		}).Label(s.moreButtonLabel()).OnClick(func() {
			if s.wall != nil {
				s.closeWorkspaceWall()
			} else if s.moreOpen {
				s.moreOpen = false
			} else {
				s.openMore()
			}
		}), k.Ink, k.R(6))
	})
}

// barLead is how far the Mac's traffic lights push what the bar draws at its
// left: their room (the window's TitleBar), 0 where there are none (Windows,
// Linux, a page's window, full screen).
func (s *Store) barLead(c *ui.Context) float32 {
	if s.p6.guestIn {
		return 0
	}
	return c.TitleBar().Left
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
	// 23 high as drawn: what takes its press is a little higher, in the bar's own space (hit_slop.go).
	sl := hitSlop(c, fingerFloor, 23, 0, 4)
	tapFeelIn(slopRound(c.Key("route-device"), sl).Label(in.device+": its workspaces, and again every device").OnClick(command("device")), k.Ink, k.R(6), sl).Children(func() {
		slopFace(ui.Row(c).Height(23).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(k.Card).Radius(k.R(6)).Border(1, k.Hair2)).Children(func() {
			if s.PathRelayed {
				p7PathDot(c, k, s.pathView())
			} else {
				steadyGap(c)
			}
			k.Glyph(c, "device", btn, 13)
			ui.Text(c, in.device).Font("Arial, Helvetica, sans-serif").FontSize(13.333).TextColor(k.SealText).NoWrap()
		})
	})
	if in.workspace == "" {
		steadyGap(c)
		steadyGap(c)
	} else {
		ui.Text(c, "/").Font(k.face()).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
		ws := tapFeel(ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Radius(k.R(6)).Key("route-workspace").
			Label("back to the workspace").OnClick(command("workspace")), k.Ink, k.R(6)).Children(func() {
			ui.Text(c, "🗂").FontSize(12).Width(15.1).NoWrap()
			ui.Text(c, in.workspace).Font(k.face()).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.SealText).NoWrap()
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
	ui.Text(c, "/").Font(k.face()).FontSize(14).TextColor(k.Dim).Width(16.5).TextAlign(ui.Center)
	ui.Row(c).Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(k.Card).Radius(k.R(6)).Border(1, k.Hair2).
		Key("route-agent").Label(in.agent).Children(func() {
		k.Glyph(c, "agent", k.Ink, 13)
		ui.Text(c, in.agent).Font(k.face()).FontSize(14).FontWeight(600).LetterSpacing(0.07).TextColor(k.SealText).NoWrap()
	})
}
