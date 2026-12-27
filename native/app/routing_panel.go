package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The routing panel (routing/RoutingPanel.tsx, routing-panel.css): the
// gateway's status, the harnesses, models and accounts, live routes, and the
// Setup terminal every button types into.

var (
	routeOK     = ui.Hex("#2a7d4f")
	routeOKInk  = ui.Hex("#1f4d14")
	routeOKBg   = ui.Hex("#dcefd3")
	routeTickBg = ui.Hex("#eef7e9")
	routeRose   = ui.Hex("#c0392b")
	routeAmber  = ui.Hex("#8f5520") // --amber-deep: the panel's shadow, a chip's "on"
	routeRed    = ui.Hex("#b42318") // --red: a chip's "off"
)

// routeChip is .cr-agents-chip: a state word in the panel's own frame.
func routeChip(c *ui.Context, k Ink, label, kind string) ui.Element {
	bg, fg, border := k.Card, k.Ink, k.Rule
	switch kind {
	case "on":
		fg, border = routeAmber, routeAmber
	case "off":
		fg, border = routeRed, routeRed
	}
	return ui.Box(c).Height(17).Padding(0, 6).Background(bg).Border(1, border).AlignItems(ui.Center).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(fg).NoWrap()
	})
}

// routeBtn is .cr-routing-btn: pixel caps, a hard shadow; primary is amber.
func routeBtn(c *ui.Context, k Ink, label string, primary, disabled bool, do func()) ui.Element {
	bg, fg := k.Card, k.Ink
	if primary {
		bg, fg = k.Gold, k.OnGold
	}
	return tapButton(routeBtnFace(c, k, label, bg, fg).Label(label), fg, 0, disabled, do)
}

// routeBtnFace is what a routeBtn shows: 24 tall, the label's own line plus the padding and the 2px frame.
func routeBtnFace(c *ui.Context, k Ink, label string, bg, fg ui.Color) ui.Element {
	return ui.Box(c).Height(24).Padding(0, 9).Background(bg).Border(2, k.Rule).Shadow(2, 2, 0, 0, k.shadow(k.Rule)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(8.5).LetterSpacing(0.68).TextColor(fg).NoWrap()
	})
}

// routeLineBtn is a routeBtn whose label may be a whole command: past w it breaks inside the
// button, which grows, rather than run off the panel (a phone cut "… INSTALL | BASH").
func routeLineBtn(c *ui.Context, k Ink, label string, w float32, primary, disabled bool, do func()) ui.Element {
	said := Caps(label)
	if wordsWidth(c, said, Mono, 8.5, 0)+0.68*float32(len([]rune(said)))+22 <= w {
		return routeBtn(c, k, label, primary, disabled, do)
	}
	bg, fg := k.Card, k.Ink
	if primary {
		bg, fg = k.Gold, k.OnGold
	}
	face := ui.Box(c).MaxWidth(w).MinHeight(24).Padding(5, 9).Background(bg).Border(2, k.Rule).Shadow(2, 2, 0, 0, k.shadow(k.Rule)).Children(func() {
		ui.Text(c, said).Font(Mono).FontSize(8.5).LetterSpacing(0.68).LineHeight(1.4).TextColor(fg).MaxWidth(w - 22)
	})
	return tapButton(face.Label(label), fg, 0, disabled, do)
}

// routeClose is a routing sheet's ✕ at the right of its head, a routeBtn 28 by 24. Under a
// finger it takes its press into the head round it: half the gap to the key on its left, and
// the sheet's padding over, under and right of it (hit_slop.go).
func routeClose(c *ui.Context, k Ink, label string, do func()) {
	sl := hitSlop(c, 28, 24, 5, 10)
	tapButtonIn(slopRound(c, sl).Label(label), k.Ink, 0, sl, false, do).Children(func() { slopFace(routeBtnFace(c, k, "✕", k.Card, k.Ink)) })
}

func routeSeg(c *ui.Context, k Ink, title, hint string, w float32) {
	ui.Row(c).Width(w).Gap(8).Margin(10, 0, 4, 0).AlignItems(ui.Center).Children(func() {
		ui.Text(c, Caps(title)).Font(Mono).FontSize(8.5).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
		if hint != "" {
			if room := w - 200; wordsWidth(c, hint, Mono, 10, 0) <= room {
				ui.Text(c, hint).Font(Mono).FontSize(10).TextColor(k.Muted).SingleLine().Width(room)
			} else {
				ui.Text(c, hint).Font(Mono).FontSize(10).TextColor(k.Muted).Grow(1).Shrink(1).MinWidth(0)
			}
		}
	})
}

func (s *Store) routingPanel(c *ui.Context, k Ink, w, h float32) {
	r := s.routing
	if r.agents != nil {
		s.routingAgentsPanel(c, k, w, h)
		return
	}
	closeIt := func() { r.open, r.addOpen = false, false; s.access.closeForm() }
	if !s.modelGuide.sheetOpen && c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	pw := min(float32(1080), w-36)
	inner := pw - 32
	ui.Box(c).Absolute().Left(0).Top(s.headH()).Size(w, h-s.headH()).ZIndex(104).Padding(18).Background(ui.RGB(45, 42, 32).Alpha(.28)).
		OnClick(closeIt).Children(func() {
		ui.Scroll(c).Width(pw).MaxHeight(h-s.headH()-36).Background(k.Card).Border(2, k.Rule).Shadow(6, 6, 0, 0, k.shadow(k.sheetEdge())).
			AlignSelf(ui.Center).OnClick(func() {}).Label("Routing").Children(func() {
			ui.Column(c).Width(pw - 4).Padding(14).Gap(6).Children(func() {
				ui.Row(c).Width(inner).Gap(10).AlignItems(ui.Center).Children(func() {
					ui.Text(c, "⇄ ROUTING").Font(Mono).FontSize(11).LetterSpacing(1.3).TextColor(k.Ink).Grow(1)
					if _, ok := s.src.(source.RoutingAgents); ok {
						routeBtn(c, k, "Agents", false, false, s.openRoutingAgents)
					}
					routeClose(c, k, "Close", closeIt)
				})
				switch {
				case !r.read:
					routeEmpty(c, k, "READING THE GATEWAY…", "one moment", inner)
				case !r.available || r.state == nil:
					routeEmpty(c, k, "NOT ON THIS BRIDGE", "this desktop does not answer for routing yet — update it", inner)
				case r.state.SchemaVersion != nil && *r.state.SchemaVersion > routeSchema:
					routeBad(c, k, "This desktop's routing is newer than this app. Update the app to read it.", inner)
				default:
					if via, _ := s.accountKnowledge(); via == "" {
						s.accountWays(c, k, inner)
					} else {
						s.accessRowsView(c, k, inner, false)
					}
					s.routeBody(c, k, r.state, inner)
				}
				if r.err != "" {
					routeBad(c, k, r.err, inner)
				}
				s.routeSetup(c, k, inner)
			})
		})
	})
}

func routeEmpty(c *ui.Context, k Ink, head, say string, w float32) {
	ui.Column(c).Width(w).Padding(18).Gap(6).Border(2, k.Hair2).Background(k.Paper2).AlignItems(ui.Center).Children(func() {
		ui.Text(c, head).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft)
		ui.Text(c, say).Font(Sans).FontSize(13).TextColor(k.Muted).Wrap().Width(w - 40).TextAlign(ui.Center)
	})
}

func routeBad(c *ui.Context, k Ink, text string, w float32) {
	ui.Text(c, text).Font(Mono).FontSize(11.5).TextColor(k.legible(routeRose)).Wrap().Width(w-16).Padding(2, 8)
}

func (s *Store) routeBody(c *ui.Context, k Ink, st *RouteState, w float32) {
	line := statusLineOf(st)
	bg, border, fg, lamp := k.Paper2, k.Rule, k.Ink, k.Dim
	switch line.Status {
	case "online":
		bg, border, fg, lamp = routeOKBg, routeOK, routeOKInk, ui.Hex("#6bbe58")
	case "offline":
		bg, border, lamp = routeRose.Alpha(.07), routeRose, routeRose
	}
	// Beside its tick and its button on a wide panel; on a narrow one what it says has the row's width.
	narrow := w-420 < wordsWidth(c, line.Text, Sans, 13, 0)
	if line.Line != "" {
		beside := float32(420 - 138) // the bar's own insets, its lamp, its name and the gaps
		if line.Source != "" {
			beside -= 140
		}
		said := Caps(line.Label + " · " + line.Line)
		narrow = narrow || wordsWidth(c, said, Mono, 8.5, 0)+0.68*float32(len([]rune(said)))+22 > beside
	}
	row := ui.Row(c).Width(w).Padding(9, 12).Gap(10).Background(bg).Border(2, border).AlignItems(ui.Center).Label("Routing status")
	if narrow {
		row.Wrap()
	}
	row.Children(func() {
		ui.Box(c).Size(10, 10).Radius(k.R(5)).Background(lamp).Border(1.5, k.Rule)
		ui.Text(c, "MAGPIE").Font(Mono).FontSize(11).LetterSpacing(1.1).TextColor(fg)
		if narrow {
			ui.Text(c, line.Text).Font(Sans).FontSize(13).TextColor(fg).Width(max(120, w-24-4-10-10-60-12))
		} else {
			ui.Text(c, line.Text).Font(Sans).FontSize(13).TextColor(fg).SingleLine().Width(w - 420)
		}
		if line.Source != "" {
			ui.Text(c, line.Source).Font(Mono).FontSize(10.5).TextColor(routeOKInk).Padding(1, 6).Border(1, routeOK).Background(routeTickBg).NoWrap()
		}
		ui.Spacer(c)
		if line.Line != "" {
			label := line.Label + " · " + line.Line
			busy := s.runningLabel(line.Line)
			if busy != "" {
				label = busy
			}
			l := line.Line
			routeLineBtn(c, k, label, w-30, true, busy != "", func() { s.runSetupLine(l) })
		}
	})
	if st.Withheld.EndpointInventory {
		routeBad(c, k, "Routing details are hidden on this device because the host configuration could not be read.", w)
	}
	if st.Withheld.ProviderData {
		routeBad(c, k, "Provider details and model choices are hidden on this device because their source cannot be verified.", w)
	}
	s.signInLink(c, k, w)
	if run := s.setupRun; run != nil && run.running {
		ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
			if run.asking == "password" {
				ui.Text(c, "It is asking for this computer’s password. Type it in the pane below and press Enter. Nothing shows as you type. If you do not have it, press Stop.").
					Font(Sans).FontSize(12).TextColor(k.Ink).Wrap().Width(w - 90)
			}
			ui.Spacer(c)
			routeBtn(c, k, "Stop", false, false, func() {
				if run.card != "" {
					s.typeKeys(run.card, "\x03")
				}
			})
		})
	}
	s.routeRisks(c, k, st, w)
	// Cookrew Cloud's models (CloudModelsRow.tsx); the guide carries them in one line while it is drawn.
	if via, _ := s.accountKnowledge(); via != "" {
		s.cloudModelsRow(c, k, w)
	}
	s.routeHarnesses(c, k, st, w)
	s.routeAccounts(c, k, st, w)
	s.shareDevicesView(c, k, w)
	s.routeLive(c, k, st, w)
	if st.Status != "absent" {
		routeSeg(c, k, "Rented sessions", "", w)
		ui.Row(c).Width(w).Padding(5, 8).Gap(10).AlignItems(ui.Center).Children(func() {
			ui.Column(c).Grow(1).Children(func() {
				ui.Text(c, "budget key · subscriptions not lent by default").Font(Sans).FontSize(12.5).FontWeight(600).TextColor(k.Ink)
				ui.Text(c, "a served session never gets this machine's route; lending a budget is the next round").Font(Sans).FontSize(11).TextColor(k.Muted)
			})
			routeTick(c, k, "read-only", "dim")
		})
	}
}

// routeTick is .cr-routing-tick (ok, dim, bad or plain).
func routeTick(c *ui.Context, k Ink, label, kind string) ui.Element {
	bg, fg, border := k.Card, k.Ink, k.Hair2
	switch kind {
	case "ok":
		bg, fg, border = routeTickBg, routeOKInk, routeOK
	case "dim":
		fg = k.Dim
	case "bad":
		bg, fg, border = ui.Hex("#fff1f0"), routeRose, routeRose
	}
	return ui.Box(c).Padding(2, 7).Background(bg).Border(1.5, border).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(11).TextColor(fg).NoWrap()
	})
}
