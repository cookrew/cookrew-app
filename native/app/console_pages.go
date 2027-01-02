package app

import (
	"context"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// The console's pages (ConsoleShell.tsx, ConsoleDevicesView.tsx), console.css's sizes.

func cdPrimary(c *ui.Context, k Ink, label string, disabled bool, click func()) ui.Element {
	b := ui.Box(c).Height(40).Padding(0, 18).Radius(k.R(999)).Background(k.Gold).AlignItems(ui.Center).Justify(ui.Center).
		Label(label).Disabled(disabled).Children(func() {
		ui.Text(c, label).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.OnGold).NoWrap()
	})
	if disabled {
		b.Opacity(0.55)
	} else {
		tapFeel(b.OnClick(click), k.Ink, k.R(999))
	}
	return b
}

// cdQuiet is console.css · .cd-quiet: a finger's height, read as a line of underlined text.
func cdQuiet(c *ui.Context, k Ink, label string, disabled bool, click func()) ui.Element {
	return cdQuietAt(c, k, label, 14, disabled, click)
}

func cdQuietAt(c *ui.Context, k Ink, label string, size float32, disabled bool, click func()) ui.Element {
	// Centred in its 40; MyGo sets the serif a pixel lower than Chrome does, so it is lifted by one.
	b := ui.Box(c).MinHeight(40).Padding(0, 0, 2, 0).Justify(ui.Center).Label(label).Disabled(disabled).Children(func() {
		ui.Text(c, label).Font(k.face()).FontSize(size).LineHeight(1.45).TextColor(k.SealText).Underline().UnderlineOffset(3).NoWrap()
	})
	if disabled {
		b.Opacity(0.55)
	} else {
		tapFeel(b.OnClick(click), k.Ink, 0)
	}
	return b
}

func cdLine(c *ui.Context, k Ink, s string) {
	ui.Text(c, s).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.InkSoft).Wrap().FillWidth()
}

// startingPage: finding out who is signed in, the page says nothing it does not know yet.
func (a *ConsoleApp) startingPage(c *ui.Context, k Ink) {
	ui.Column(c).Fill().Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Label(ProductName).Children(func() {
		brandWelcome(c, 220)
	})
}

// signInPage is ConsoleShell.tsx · SignIn.
func (a *ConsoleApp) signInPage(c *ui.Context, k Ink, notice string) {
	ui.Column(c).Fill().Background(k.Paper).Padding(20).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Column(c).FillWidth().MaxWidth(520).Gap(14).AlignItems(ui.Start).Children(func() {
			brandWelcome(c, 220)
			ui.Text(c, "A workspace for people and AI agents to make ideas real.").Font(k.face()).FontSize(16).TextColor(k.InkSoft).Wrap()
			cdPrimary(c, k, "Sign in", a.busy, a.signIn).Key("cd-sign-in")
			line := a.line
			if line == "" {
				line = notice
			}
			if line != "" {
				cdLine(c, k, line)
			}
		})
	})
}

func (a *ConsoleApp) signIn() {
	a.busy, a.line = true, ""
	go func() {
		started := a.C.Runtime.SignIn(a.ctx)
		a.update(func() {
			// Started, the browser is on its way to the sign-in page: the button stays as it is.
			if !started.OK {
				a.line, a.busy = started.Message, false
			}
		})
	}()
}

// devicesPage is ConsoleDevicesView.tsx: the top bar, a notice, the gate, and the account's machines.
func (a *ConsoleApp) devicesPage(c *ui.Context, k Ink, view console.View, notice string) {
	ww, wh := innerSize(c)
	session := a.C.Session.Get()
	list := a.C.Devices.Get()
	gate := a.C.Gate.Get()
	nameOf := func(id string) string {
		for _, m := range list.Machines {
			if m.Row.ID == id {
				return m.Row.Name
			}
		}
		return ""
	}
	// NO DEVICES LEVEL (owner 2026-12-19): a console goes into a machine by itself (phone_home.go ·
	// phoneHome), its machines in the dock. This page stands only while none can be gone into —
	// the gate to prove, no machine yet, the list unread, a notice, a sandbox the address names —
	// as one card under the bar: no canvas, no bar of stops, no search over every machine.
	a.devices.Skin = skinFrom(a.Skin)
	st := &a.devices
	ui.Box(c).Fill().Background(k.Paper).Children(func() {
		ui.Column(c).Fill().Children(func() {
			ui.Box(c).Size(ww, HeaderH).Background(k.Paper).Children(func() {
				ui.Box(c).Absolute().Left(0).Right(0).Bottom(0).Height(1).Background(k.Hair2)
				At(brandSymbol(c, 23), 16, 11.5)
				st.consoleAvatar(c, k, 16, 10)
			})
			// Under its bar the page scrolls: with a row for each machine the card is taller than a phone.
			ui.Scroll(c).FillWidth().Grow(1).Key("cd-landing").Children(func() {
				pad := func(body func()) {
					ui.Column(c).FillWidth().MaxWidth(560).AlignSelf(ui.Center).Padding(16, 20, 0, 20).Children(body)
				}
				if notice != "" {
					pad(func() {
						// console.css · .cd-notice: the words and a quiet ×, a finger's height.
						ui.Row(c).FillWidth().Padding(10, 14).Gap(12).Radius(k.R(10)).Border(1, k.Hair2).Background(k.Card).AlignItems(ui.Center).Children(func() {
							ui.Text(c, notice).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.Ink).Wrap().Grow(1)
							cdQuiet(c, k, "×", false, a.C.Runtime.DismissNotice).Label("Dismiss").Key("cd-dismiss")
						})
					})
				}
				if gate.Status == "closed" {
					pad(func() { a.gateCard(c, k, gate, nameOf(view.Wants)) })
				}
				// THE LINE OVER THE MACHINES THAT ASK THIS DEVICE TO PAIR, with the way to do it
				// (ConsoleDevicesView.tsx · pairingBanner + PairLink): every machine takes only sealed
				// connections, and only its code, typed on the pair page, opens it.
				if line := console.PairingBanner(pairingNames(list.Machines)); line != "" {
					pad(func() {
						ui.Column(c).FillWidth().Padding(12, 14).Gap(10).Radius(k.R(10)).Border(1, k.Hair2).Background(k.Card).Children(func() {
							ui.Text(c, line).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.Ink).Wrap()
							cdPrimary(c, k, "Pair this device", false, a.openPair).Key("cd-pair-this")
						})
					})
				}
				// ConsoleDevicesView.tsx (dev 0.6.109): the shared sandbox the address selects.
				if view.SelectedSandbox != "" {
					pad(func() { a.p4SelectedSandbox(c, k, view.SelectedSandbox, session.Username) })
				} else {
					steadyGap(c)
				}
				if list.Error != "" {
					pad(func() { cdLine(c, k, list.Error) })
				}
				// No machine to go into: the way to one (the dock's New device, here before any dock).
				if list.Status == "ready" && view.SelectedSandbox == "" && (len(list.Machines) == 0 || gate.Status != "closed") {
					pad(func() {
						say := "None of your machines can be opened just now."
						if len(list.Machines) == 0 {
							say = "No machines yet. Install Cookrew on a computer and sign in to this account there, or add one here."
						}
						// A sandbox on its way says so from the press until its machine is here.
						st.watchSandboxes()
						panel, pending, _ := st.deviceExtras()
						if o, ok := consoleStarting(pending); ok {
							say = consoleOrderSay(o)
						}
						// The machines that can be gone into after all (one left, or one that sent the app
						// back and is not tried again by itself for a while): a press opens each.
						var open []console.ConsoleMachine
						for _, m := range list.Machines {
							if m.Standing == "live" || m.Standing == "reading" || m.Standing == "locked" {
								open = append(open, m)
							}
						}
						if len(open) > 0 {
							say = "Open one of your machines."
						}
						ui.Column(c).FillWidth().Padding(12, 14).Gap(10).Radius(k.R(10)).Border(1, k.Hair2).Background(k.Card).Children(func() {
							ui.Text(c, say).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.Ink).Wrap()
							if panel != nil {
								st.consoleOrderRows(c, k, panel, pending, say)
							}
							st.deadSandboxRows(c, k) // a sandbox that stopped answering: since when, and Remove (console_dead_sandbox.go)
							// Each other machine that cannot be gone into says why, in its own words (console_why_not.go).
							whyNotRows(c, k, consoleWhyNot(list.Machines, notice))
							for _, m := range open {
								id := m.Row.ID
								cdQuiet(c, k, "Open "+shownOr(m.Row.Name, "your machine"), false, func() { a.C.Runtime.Open(id, "", "", "") }).Key("cd-open-" + id)
							}
							cdPrimary(c, k, "＋ New device", false, st.openNewDevice).Key("cd-new-device")
						})
					})
				}
				if shared := a.consoleLandingShared(view.SelectedSandbox); len(shared) > 0 {
					pad(func() { a.consoleSharedRooms(c, k, shared) }) // rooms others shared with this account (console_shared_rooms.go)
				}
				ui.Box(c).Height(20) // room under the last card
			})
		})
		// The one menu (the account's rows): the avatar's, as in a machine.
		if st.moreOpen {
			ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(100).OnClick(func() { st.moreOpen = false }).Children(func() {
				menu := ui.Column(c).Absolute().Top(44).Right(16).Width(min(260, ww-16)).Padding(4).Background(k.Card).Radius(k.R(12)).
					Border(1, k.Hair2).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).Key("cd-door-menu")
				k.Panel(menu, "menu").OnClick(func() {}).Children(func() { st.consoleAccountRows(c, k) })
			})
		}
		// A new device (NewDeviceSheet), the desktop's sheet.
		if st.teams.device != nil {
			st.newDeviceView(c, k, ww, wh)
		}
	})
}

// gateCard is ConsoleDevicesView.tsx · Gate.
func (a *ConsoleApp) gateCard(c *ui.Context, k Ink, g console.GateState, wants string) {
	ui.Column(c).FillWidth().Padding(16, 18).Radius(k.R(12)).Border(1, k.Hair2).Background(k.Card).Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).
		Label("Prove it is you").Children(func() {
		opens := ""
		if wants != "" {
			opens = ", and " + wants + " opens"
		}
		ui.Text(c, "Prove it’s you once to see inside your machines"+opens+". It lasts twelve hours on this browser.").
			Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.Ink).Wrap().FillWidth()
		ui.Row(c).Gap(16).MarginY(12).AlignItems(ui.Center).Children(func() {
			if g.Ways != nil && g.Ways.Passkey {
				cdPrimary(c, k, "Use a passkey", g.Busy, func() { go a.C.Gate.WithPasskey(a.ctx) }).Key("cd-passkey")
			}
			// The passkey in the phone's browser: the same trip as the password, to the auth
			// host, which takes either (registry auth-grant.ts), and the app collects the pass.
			if g.Ways != nil && g.Ways.InBrowser {
				cdPrimary(c, k, "Use your passkey in the browser", g.Busy, func() { go a.C.Gate.WithPassword(a.ctx, a.C.Router.Get().Path()) }).Key("cd-passkey-browser")
			}
			if g.Ways != nil && g.Ways.Password {
				go_ := func() { go a.C.Gate.WithPassword(a.ctx, a.C.Router.Get().Path()) }
				if g.Ways.Passkey || g.Ways.InBrowser {
					cdQuiet(c, k, "Use the account password", g.Busy, go_).Key("cd-password")
				} else {
					cdPrimary(c, k, "Use the account password", g.Busy, go_).Key("cd-password")
				}
			}
			if g.Ways == nil {
				cdQuiet(c, k, "Try again", g.Busy, func() { go a.C.Gate.Check(context.Background()) }).Key("cd-gate-again")
			}
		})
		if g.Line != "" {
			cdLine(c, k, g.Line)
		}
	})
}

// pairingNames are the machines whose tile asks this device to pair (console-devices.ts · pairingBanner).
func pairingNames(machines []console.ConsoleMachine) []string {
	var names []string
	for _, m := range machines {
		if m.Say == console.SealedOnlyTile {
			names = append(names, m.Row.Name)
		}
	}
	return names
}
