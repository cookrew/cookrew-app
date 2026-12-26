package app

import (
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"
)

// LaunchSettingsSheet.tsx as the ink theme draws it (P1): a .gs-sheet.gs-small
// 460 wide and at most 90vh, 22/24 in with nothing under the foot, its parts in
// .ls-group frames under .ls-sec heads. The acts are the ones the sheet always
// had (launch_settings.go); only the drawing is the renderer's.

func (s *Store) launchSettingsView(c *ui.Context, k Ink, w, h float32) {
	l := s.launch
	closeIt := func() { s.launch = nil }
	// Magpie's sheet holds the keys while it is up — even on a page that only
	// says why it cannot open.
	if !s.modelGuide.sheetOpen && c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	if l.status == nil {
		return
	}
	pw := min(float32(460), w-40)
	inner := pw - 50
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(110).Background(k.Scrim).
		AlignItems(ui.Center).Justify(ui.Center).OnClick(closeIt).Children(func() {
		k.Panel(ui.Column(c).Width(pw).MaxHeight(h*0.9).Clip().Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).
			Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))), "sheet").
			OnClick(func() {}).Label("Launch settings").Children(func() {
			// The head and what is not saved yet stand still, the settings scroll between them: Save was
			// under the fold, and a change closed on was lost with nothing said.
			ui.Column(c).Width(pw-2).Shrink(0).Padding(22, 24, 0, 24).Children(func() {
				ui.Row(c).Width(inner).MinHeight(27).AlignItems(ui.Center).Children(func() {
					p1HeadTitle(c, k, "Launch settings")
					ui.Spacer(c)
					p1Close(c, k, closeIt)
				})
			})
			ui.Scroll(c.Key("launch-scroll")).Width(pw-2).Shrink(1).MinHeight(0).Padding(0, 24, 0, 24).Children(func() {
				p1LsSec(c, k, "This computer", "On next start", false, inner)
				p1LsGroup(c, k, inner, func(rw float32) { l.hostRow(c, k, rw) }, func(rw float32) {
					l.toggleRow(c, k, "multiInstance", "Run workspaces independently", &l.draft.MultiInstance,
						"Each workspace keeps its own address, and served crews keep answering.",
						"One workspace at a time: the one you leave is dropped, its agents keep running.",
						"Off: Cookrew holds one workspace at a time and drops the one you leave, though agents there keep running. Workspaces lose their own addresses, served crews stop answering, and a phone that switches workspace moves this window too.", rw)
				}, func(rw float32) {
					l.toggleRow(c, k, "interactiveBrowser", "Run pages in Chrome", &l.draft.InteractiveBrowser,
						"Pages keep running in a background Chrome, and a phone can use them live.",
						"Pages live in this window, and a phone sees pictures of them.",
						"On: pages run in a background Chrome, keep going in workspaces you are not in, and a phone can watch and use them live. Off: pages live in this window, and a phone only sees pictures of them. Needs Chrome, Chromium or Edge; without one this stays off.", rw)
				})
				l.advancedRow(c, k, inner)
				p1LsSec(c, k, "Magpie", "Right away", true, inner)
				s.magpieSheetSwitches(c, k, l, inner)
				s.sheetDevicesView(c, k, l, inner)
			})
			ui.Column(c).Width(pw-2).Shrink(0).Padding(0, 24, 14, 24).Children(func() { l.foot(c, k, s, inner) })
		})
	})
}

// p1LsSec is .ls-sec: its name in 600 10px mono at .1em, and when the choices
// apply in an .ls-badge (↻ on next start, a moss ● right away); 16 above, 6 under.
func p1LsSec(c *ui.Context, k Ink, title, when string, now bool, w float32) {
	ui.Row(c).Width(w).Height(17).Margin(16, 0, 6, 0).Gap(10).AlignItems(ui.Center).Children(func() {
		ui.Text(c, Caps(title)).Label(title).Font(Mono).FontSize(10).FontWeight(600).LetterSpacing(1).TextColor(k.Muted).NoWrap()
		ui.Spacer(c)
		if when == "" {
			return
		}
		mark, markInk := "↻", k.InkSoft
		if now {
			mark, markInk = "●", k.Moss
		}
		// .ls-badge: 600 9.5px mono at .04em (a span takes no spacing: two runs), its ::before in
		// its own ink; the ::before's space is the row's gap (a run's own trailing space is dropped).
		ui.Row(c).Height(17).Padding(0, 6).Gap(6.1).Border(1, k.Hair2).AlignItems(ui.Center).Label(when).Children(func() {
			ui.Text(c, mark).Font(Mono).FontSize(9.5).FontWeight(600).LetterSpacing(0.38).TextColor(markInk).NoWrap()
			ui.Text(c, when).Font(Mono).FontSize(9.5).FontWeight(600).LetterSpacing(0.38).TextColor(k.InkSoft).NoWrap()
		})
	})
}

// p1LsSwitchRow is an .ls-row whose control is an .ls-toggle; the label is the
// toggle's <label>, so pressing the line flips it.
func p1LsSwitchRow(c *ui.Context, k Ink, w float32, key, label string, on, disabled bool, toggle func(bool), wide func(inner float32)) {
	inner := w - 24
	ui.Column(c).Width(w).Padding(8, 12).Gap(2).Children(func() {
		row := ui.Row(c).Width(inner).Gap(14).AlignItems(ui.Center).Key("launch-" + key).Label(label).Children(func() {
			ui.Text(c, label).Font(Sans).FontSize(13).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).Grow(1).Wrap()
			t := ui.Box(c).Children(func() { p1LsToggle(c, k, on) })
			if disabled {
				t.Opacity(.45)
			}
		})
		if !disabled {
			tapFeel(row.OnClick(func() { toggle(!on) }), k.Ink, 0)
		}
		if wide != nil {
			wide(inner)
		}
	})
}

func (l *launchSheet) hostRow(c *ui.Context, k Ink, rw float32) {
	hosts := []string{"herdr", "tmux", "direct"}
	if !slices.Contains(hosts, l.draft.Multiplexer) {
		hosts = append(hosts, l.draft.Multiplexer)
	}
	held := l.pinned("multiplexer")
	labels := map[string]string{"direct": "Direct"}
	p1LsRow(c, k, rw, "Terminal host", func() {
		ui.Box(c).Label("Terminal host").Children(func() {
			p1LsSegLabelled(c, k, hosts, labels, l.draft.Multiplexer, held, "Terminal host ", func(host string) { l.draft.Multiplexer = host; l.edit() })
		})
	}, func(w float32) {
		if l.draft.Multiplexer == "direct" {
			p1LsHint(c, k, "Agents end when Cookrew quits or its window closes.", w)
		} else {
			p1LsHint(c, k, "Agents outlive the app. Tried first; if it is not installed, Cookrew falls back to the next one.", w)
		}
		if l.movesHost() {
			// .ls-callout: a rose edge on the card's cream, 6/8 in, 4 above.
			ui.Box(c).Width(w).Margin(4, 0, 0, 0).Padding(6, 8).Background(k.Card).InsetShadow(3, 0, 0, 0, routeRose).Children(func() {
				ui.Text(c, "After a restart, each agent moves when its workspace next opens: it is stopped on the old host and resumed on this one, so a turn in progress is lost. Other terminals stay on the old host, and a new one starts beside them.").
					Font(Sans).FontSize(11.5).LineHeight(1.4).TextColor(k.Ink).Wrap().Width(w - 19)
			})
		}
		if held {
			lsPinned(c, k, "multiplexer", w)
		}
	})
}

func (l *launchSheet) toggleRow(c *ui.Context, k Ink, key, label string, value *bool, on, off, more string, w float32) {
	p1LsSwitchRow(c, k, w, key, label, *value, l.pinned(key), func(v bool) { *value = v; l.edit() }, func(iw float32) {
		if *value {
			p1LsHint(c, k, on, iw)
		} else {
			p1LsHint(c, k, off, iw)
		}
		p1LsMore(c, k, key+" details", l.details[key], more, iw, func() { l.details[key] = !l.details[key] })
		if l.pinned(key) {
			lsPinned(c, k, key, iw)
		}
	})
}

func (l *launchSheet) advancedRow(c *ui.Context, k Ink, w float32) {
	arrow := "▸"
	if l.advanced {
		arrow = "▾"
	}
	host := strings.TrimPrefix(strings.TrimPrefix(l.draft.Registry, "https://"), "http://")
	// .ls-advanced: 8 above; its summary 4/0 in, 600 10px mono at .08em, upper,
	// the registry's host beside it in 400 11px mono, 8 apart.
	tapFeel(ui.Row(c).Height(22).Margin(8, 0, 0, 0).Gap(8).AlignItems(ui.Center).Label("Advanced").OnClick(func() { l.advanced = !l.advanced }), k.Ink, 0).Children(func() {
		ui.Text(c, arrow+" ADVANCED").Font(Mono).FontSize(10).FontWeight(600).LetterSpacing(.8).TextColor(k.Muted).NoWrap()
		ui.Text(c, host).Font(Mono).FontSize(11).TextColor(k.Muted).NoWrap()
	})
	if !l.advanced {
		return
	}
	held := l.pinned("registry") || l.status.SignedIn
	p1LsGroup(c, k, w, func(rw float32) {
		inner := rw - 24
		ui.Column(c).Width(rw).Padding(8, 12).Gap(2).Children(func() {
			ui.Text(c, "Registry").Font(Sans).FontSize(13).FontWeight(600).LineHeight(1.3).TextColor(k.Ink)
			imeTextInputBase(c.Key("launch-registry"), &l.draft.Registry).Label("Registry").Font(Mono).FontSize(12).TextColor(k.InkSoft).
				Background(k.Paper).Border(1, k.Rule).Radius(k.R(8)).Height(36).Padding(0, 11).Width(inner).Disabled(held).OnChange(l.edit)
			p1LsHint(c, k, "Your account, phones reaching you from anywhere, and served crews all go through it.", inner)
			if l.status.SignedIn {
				p1LsHint(c, k, "Sign out to change this: your session belongs to this registry.", inner)
			}
			if l.pinned("registry") {
				lsPinned(c, k, "registry", inner)
			}
		})
	}, func(rw float32) {
		p1LsRow(c, k, rw, "", nil, func(iw float32) {
			ui.Row(c).Width(iw).Gap(14).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "Put these back to what a fresh install uses.").Font(Sans).FontSize(11.5).LineHeight(1.4).TextColor(k.Muted).Grow(1)
				p1SmallBtn(c, k, "Use defaults", l.busy, l.reset)
			})
		})
	})
}

// magpieSheetSwitches is MagpieSwitches' sheet variant (.mg-switches.ls-group), on the guide's state.
func (s *Store) magpieSheetSwitches(c *ui.Context, k Ink, l *launchSheet, w float32) {
	g := &s.modelGuide
	if g.live == nil || g.live.Values == nil {
		return
	}
	on, remote := g.live.Values.Magpie, g.remoteOn()
	pinned := func(key string) bool { return slices.Contains(g.live.Pinned, key) }
	var settingsRow func(float32)
	if on {
		settingsRow = func(rw float32) {
			label := "Open"
			if g.pageBusy {
				label = "Opening…"
			}
			p1LsRow(c, k, rw, "Magpie settings", func() {
				p1SmallBtn(c, k, label, g.pageBusy, s.openMagpieSettings).Label("Open Magpie settings")
			}, func(iw float32) {
				p1LsHint(c, k, "Accounts, keys, routing groups and Remote magpie, in a browser card here.", iw)
			})
		}
	}
	p1LsGroup(c, k, w, func(rw float32) {
		p1LsSwitchRow(c, k, rw, "magpie", "Use Magpie", on, g.liveBusy || pinned("magpie"), func(v bool) { s.changeMagpieSwitch("magpie", v) }, func(iw float32) {
			if on {
				p1LsHint(c, k, "Agents’ models go through Magpie: every subscription, key and routing group in one place.", iw)
			} else {
				p1LsHint(c, k, "Every agent runs on its own sign-in.", iw)
			}
			p1LsMore(c, k, "magpie details", l.details["magpie"], "Route agents’ models through Magpie: one place for every subscription, API key and routing group. Off: every agent runs on its own sign-in, and Cookrew shows no Magpie way in.", iw, func() { l.details["magpie"] = !l.details["magpie"] })
			if pinned("magpie") {
				p1LsHint(c, k, "Set by COOKREW_MAGPIE when Cookrew started.", iw)
			}
		})
	}, func(rw float32) {
		p1LsSwitchRow(c, k, rw, "magpieRemote", "Use another computer’s Magpie", remote, g.liveBusy || !on || pinned("magpieRemote"), func(v bool) { s.changeMagpieSwitch("magpieRemote", v) }, func(iw float32) {
			if on {
				p1LsHint(c, k, "Use the models on another computer you own, or share this one’s, each with its own key and daily cap.", iw)
				p1LsMore(c, k, "magpieRemote details", l.details["magpieRemote"], "Connect a Magpie running on another computer you own and use its accounts, or share this one with your devices, each with its own key and daily cap.", iw, func() { l.details["magpieRemote"] = !l.details["magpieRemote"] })
			} else {
				p1LsHint(c, k, "Turn on Magpie first.", iw)
			}
			if pinned("magpieRemote") {
				p1LsHint(c, k, "Set by COOKREW_MAGPIE_REMOTE when Cookrew started.", iw)
			}
		})
	}, settingsRow)
	if g.pageProblem != "" {
		routeBad(c, k, g.pageProblem, w)
	}
	if g.liveProblem != "" {
		routeBad(c, k, g.liveProblem, w)
	}
}

// p1SmallBtn is .gs-ghost.ls-small-btn: the boxed ghost, 4/8 in.
func p1SmallBtn(c *ui.Context, k Ink, label string, disabled bool, do func()) ui.Element {
	b := ui.Row(c).Height(25).Padding(0, 8).AlignItems(ui.Center).Background(k.Card).Border(2, k.Rule).Label(label).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(9.5).LetterSpacing(.76).TextColor(k.InkSoft).NoWrap()
	})
	if disabled {
		b.Opacity(.45)
	} else {
		tapFeel(b.OnClick(do), k.Ink, 0)
	}
	return b
}

// p1LsSegLabelled is p1LsSeg with each option labelled "<prefix><label>".
func p1LsSegLabelled(c *ui.Context, k Ink, options []string, labels map[string]string, chosen string, disabled bool, prefix string, pick func(string)) {
	ui.Row(c).Border(1.5, k.Rule).Children(func() {
		for i, opt := range options {
			label := opt
			if l, ok := labels[opt]; ok {
				label = l
			}
			bg, fg := ui.Transparent, k.Ink
			if opt == chosen {
				bg, fg = k.Ink, k.Card
			}
			b := ui.Row(c).Height(19).Padding(0, 9).AlignItems(ui.Center).Background(bg).Label(prefix + label).Children(func() {
				ui.Text(c, label).Font(Mono).FontSize(11).FontWeight(600).TextColor(fg).NoWrap()
			})
			if i > 0 {
				b.BorderWidth(0, 0, 0, 1.5).BorderColor(k.Rule)
			}
			if disabled {
				b.Opacity(.5)
			} else {
				o := opt
				tapFeel(b.OnClick(func() { pick(o) }), k.Ink, 0)
			}
		}
	})
}
