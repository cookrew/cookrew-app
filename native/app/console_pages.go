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
	ui.Column(c).Fill().Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Label("Cookrew").Children(func() {
		ui.Text(c, "Cookrew").Font(k.face()).FontSize(34).FontWeight(600).TextColor(k.Ink)
	})
}

// signInPage is ConsoleShell.tsx · SignIn.
func (a *ConsoleApp) signInPage(c *ui.Context, k Ink, notice string) {
	ui.Column(c).Fill().Background(k.Paper).Padding(20).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Column(c).FillWidth().MaxWidth(520).Gap(14).AlignItems(ui.Start).Children(func() {
			ui.Text(c, "Cookrew").Font(k.face()).FontSize(34).FontWeight(600).LineHeight(1.1).TextColor(k.Ink)
			ui.Text(c, "Your machines and their agents, from any browser.").Font(k.face()).FontSize(16).TextColor(k.InkSoft).Wrap()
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
	ui.Box(c).Fill().Background(k.Paper).Children(func() {
		ui.Column(c).Fill().Children(func() {
			a.topBar(c, k, ww, session.Username)
			pad := func(body func()) {
				ui.Column(c).FillWidth().Padding(16, 20, 0, 20).Children(body)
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
			if list.Status == "ready" && len(list.Machines) == 0 && view.SelectedSandbox == "" {
				pad(func() {
					cdLine(c, k, "No machines yet. Install Cookrew on a computer and sign in to this account there.")
				})
			}
			// The canvas fills what the head and the gate leave (console.css · .cd-canvas).
			ui.Box(c).FillWidth().Grow(1).Clip().Children(func() {
				// canvasTop is read in the window, which the root pads by the top inset; wh is what the
				// insets leave, so the inset comes off canvasTop too.
				inTop, _, _, _ := c.SafeArea()
				cw, ch := float64(ww), float64(wh)-(a.canvasTop-float64(inTop))
				opening := ""
				if view.Kind == "entering" {
					opening = view.Machine
				}
				ui.Box(c).Fill().Draw(func(_ *ui.Painter, r ui.Rect) {
					if r.Y != float32(a.canvasTop) {
						a.canvasTop = float64(r.Y)
						c.Invalidate()
					}
				})
				a.mu.Lock()
				a.devicesCanvas(c, k, cw, ch, opening)
				a.mu.Unlock()
				if opening != "" {
					name := nameOf(opening)
					if name == "" {
						name = "your machine"
					}
					// console.css · .cd-canvas .cd-opening: a pill above the bar, centred.
					ui.Row(c).Absolute().Left(0).Right(0).Bottom(28 + 72).Justify(ui.Center).ZIndex(45).PassThrough().Children(func() {
						ui.Box(c).Padding(6, 14).Radius(k.R(999)).Border(1, k.Hair2).Background(k.Card).Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).
							Label("Opening " + name + "…").Children(func() {
							ui.Text(c, "Opening "+name+"…").Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.InkSoft).NoWrap()
						})
					})
				}
			})
		})
		if a.menuOpen {
			a.accountMenu(c, k, session.Username)
		}
		// A new device, from the canvas's door or its tile (ConsoleDeviceCanvas.tsx · NewDeviceSheet).
		if a.devices.teams.device != nil {
			a.devices.newDeviceView(c, k, ww, wh)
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

// topBar is ConsoleDevicesView.tsx · TopBar: the Co, the route (Devices), and the account's avatar.
func (a *ConsoleApp) topBar(c *ui.Context, k Ink, w float32, username string) {
	ui.Box(c).Size(w, HeaderH).Background(k.Paper).Children(func() {
		ui.Box(c).Absolute().Left(0).Right(0).Bottom(0).Height(1).Background(k.Hair2)
		At(ui.Icon(c, IconOf("mark")).Size(20, 25).TextColor(markInkOn(k.Paper, k.Dark)).Label("Cookrew"), 16, 11.5)
		At(ui.Row(c).Height(23).Padding(0, 9).Gap(6).AlignItems(ui.Center).Background(k.Card).Radius(k.R(6)).Border(1, k.Hair2).Label("Route").Children(func() {
			k.Glyph(c, "device", k.Ink, 13)
			ui.Text(c, "Devices").Font("Arial, Helvetica, sans-serif").FontSize(13.333).TextColor(k.Ink).NoWrap()
		}), 48, 12.5)
		// The app's avatar, in a finger's box: the console holds its own controls to 40px.
		tapFeel(ui.Box(c).Absolute().Right(12).Top(4).Size(40, 40).AlignItems(ui.Center).Justify(ui.Center).
			Label("Account @"+username).Key("cd-acct").OnClick(func() { a.toggleMenu() }), k.Ink, 0).Children(func() {
			ui.Box(c).Size(24, 24).Radius(k.R(12)).Background(k.Gold).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, consoleInitials(username)).Font(Mono).FontSize(10).FontWeight(600).TextColor(k.Ink)
			})
		})
	})
}

// toggleMenu opens or closes the account's menu; opening it asks about
// notifications (m17_push.go · ConsolePushItem is asked on the press).
func (a *ConsoleApp) toggleMenu() {
	a.menuOpen = !a.menuOpen
	if a.menuOpen {
		a.m17PushOpening()
		return
	}
	a.push.open = false
}

// closeMenu closes it, and lets go of what it was asked.
func (a *ConsoleApp) closeMenu() {
	a.menuOpen = false
	a.push.open = false
}

// accountMenu: @user, Account & security (the auth host's page), Sign out.
func (a *ConsoleApp) accountMenu(c *ui.Context, k Ink, username string) {
	ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).PassThrough().OnClick(a.closeMenu)
	// console.css · .cd-acct-menu: under the avatar, at least 200 wide, a grid of what it holds.
	ui.Column(c).Absolute().Right(16).Top(44).MinWidth(200).MaxWidth(288).Padding(10, 14).Gap(2).AlignItems(ui.Start).
		Radius(k.R(12)).Border(1, k.Hair2).Background(k.Card).Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).ZIndex(60).
		Label("@" + username).Children(func() {
		// 4/6 in the renderer; MyGo sets this serif 2 px lower than Chrome does.
		ui.Box(c).Padding(2, 0, 8, 0).Children(func() {
			ui.Text(c, "@"+username).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.InkSoft)
		})
		cdQuiet(c, k, "Account & security", false, func() {
			a.menuOpen = false
			a.C.Visit(a.C.Config.AccountPage())
		}).Key("cd-account-page")
		// "Turn on notifications", and the browsers the account tells (ConsolePushItem.tsx).
		a.m17PushMenu(c, k)
		cdQuiet(c, k, "Sign out", false, func() {
			a.menuOpen = false
			go a.C.Runtime.SignOut(a.ctx)
		}).Key("cd-sign-out")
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
