package app

import (
	"slices"

	"github.com/egoist/mygo/ui"
)

// AccountWays.tsx as first-run.css draws it (P1): .fr-accounts in the tool
// check and the Routing panel — the head, the lede, MagpieSwitches as
// .mg-switches, then each way as an .fr-access-row (frRow, bare), the own
// endpoint's rows, and the default model when Magpie has none.
func (s *Store) accountWays(c *ui.Context, k Ink, w float32) {
	st := s.accountRoute()
	via, known := s.accountKnowledge()
	ui.Column(c).Width(w).Margin(22, 0, 4, 0).Label("Account ways").Children(func() {
		// .fr-access-head: 600 13/1.4 mono, 6 under.
		// The box starts where .fr-accounts does (P5 anchors on it); its first line
		// gives the pixel back, so the words stay where the renderer draws them.
		ui.Text(c, "Connect an AI account").Font(Mono).FontSize(13).FontWeight(600).LineHeight(1.4).TextColor(k.Ink).NoWrap().Margin(-1, 0, 0, 0)
		lede := "Agents need an AI account to run on. Pick any way below; you can add more later under Routing."
		switch via {
		case "claude":
			lede = "Ready: Claude Code is signed in."
		case "codex":
			lede = "Ready: Codex is signed in."
		case "endpoint":
			lede = "Ready: agents run on your own endpoint."
		case "magpie":
			lede = "Ready: new agents go through Magpie."
		default:
			if st != nil && !known {
				lede = "The default route is hidden on this device; its selection is unknown."
			}
		}
		// .fr-why: 11.5/1.45 in muted.
		ui.Box(c).Width(w).Margin(11.5, 0, 0, 0).Children(func() {
			ui.Text(c, lede).Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).Wrap().Width(w)
		})
		if st != nil && st.Withheld.EndpointInventory {
			p1FrNote(c, k, "Routing details are hidden on this device because the host configuration could not be read.", w)
		}
		if st != nil && st.Withheld.ProviderData {
			p1FrNote(c, k, "Provider details and model choices are hidden on this device because their source cannot be verified.", w)
		}
		s.magpieSwitches(c, k, w, st != nil && (st.Status != "absent" || st.SwitchedOff))
		held := s.setupRun != nil && s.setupRun.running
		press := func(label, line string) {
			if line == "" {
				return
			}
			if running := s.runningLabel(line); running != "" {
				label = running
			}
			frFix(c, k, label, label, held, func() { s.runSetupLine(line) })
		}
		way := func(title, does string, act func()) {
			r := frRowData{bare: true, name: title, does: does}
			if act != nil {
				// .fr-way-act: the presses side by side, 6 apart.
				r.button = func(c *ui.Context, k Ink) { ui.Row(c).MaxWidth(w).Wrap().Gap(6).AlignItems(ui.Center).Children(act) }
			}
			s.frRow(c, k, w, r)
		}
		if st != nil && st.Status == "offline" {
			way("Magpie is installed but not running.", "", func() { press("Start Magpie", st.Setup.ServeLine) })
		}
		lines := subscriptionLines(st)
		does := "Sign in with the plan you already pay for. A browser page opens; come back here when it says you are signed in."
		if len(lines) == 0 {
			does = "Install Claude Code or Codex above first, or install Magpie."
		}
		way("Claude or ChatGPT subscription", does, func() {
			for _, l := range lines {
				press(l.name, l.line)
			}
		})
		g := &s.modelGuide
		absent := st == nil || st.Status == "absent"
		needs := func() {
			ui.Text(c, "Needs Magpie on this computer.").Font(Mono).FontSize(10.8).TextColor(k.Ink).NoWrap()
			if st != nil && st.Status == "absent" {
				press("Install Magpie", st.Setup.InstallLine)
			}
		}
		if g.magpieOn() {
			way("API key", "In Magpie’s settings choose Providers › Add, pick the vendor and paste its key there. Magpie keeps it; it never passes through a terminal or Cookrew.", func() {
				if absent {
					needs()
					return
				}
				// Always the press (AccountWays.tsx): where there is no Magpie guide,
				// openMagpieSettings opens the sheet and says so.
				frFix(c, k, "Open Magpie settings", "Open Magpie settings", g.pageBusy, s.openMagpieSettings)
			})
			if !absent {
				s.cloudModelsRow(c, k, w)
			}
			if g.remoteOn() || g.live == nil {
				var act func()
				if absent {
					act = needs
				}
				way("Another computer’s Magpie", "Use the accounts, quota and routing groups of a Magpie on another of your computers, over an encrypted link: see Your computers. Nobody copies or types a key.", act)
			}
		}
		s.accessRowsView(c, k, w, true)
		if st != nil && st.Status == "online" && st.DefaultModel == nil && !st.Withheld.DefaultModel && !st.Withheld.EndpointInventory && !st.Withheld.ProviderData && len(st.Models) > 0 {
			s.accountDefault(c, k, w, st.Models)
		}
	})
}

// p1FrNote is a .fr-note line: 11.5/1.45 in the ink.
func p1FrNote(c *ui.Context, k Ink, text string, w float32) {
	ui.Text(c, text).Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Ink).Wrap().Width(w)
}

// magpieSwitches is MagpieSwitches.tsx in the account guide (.mg-switches):
// two .mg-check rows (the browser's checkbox, the words 10 beside it), Open
// Magpie settings with its note under it, and when it applies; 10 apart,
// 11.5 above (the lede's line) and 14 under.
func (s *Store) magpieSwitches(c *ui.Context, k Ink, w float32, installed bool) {
	g := &s.modelGuide
	if g.live == nil || g.live.Values == nil {
		return
	}
	// 15 under rather than 14: the check rows round a pixel shorter here.
	ui.Column(c).Width(w).Margin(11.5, 0, 15, 0).Gap(10).Children(func() {
		check := func(name, label, detail string, checked, blocked bool) {
			pinned := slices.Contains(g.live.Pinned, name)
			off := g.liveBusy || blocked || pinned
			row := ui.Row(c).Width(w).Gap(10).AlignItems(ui.Start).Key("guide-switch-" + name).Label(label).Children(func() {
				p1Checkbox(c, k, checked, off)
				ui.Column(c).Width(w - 23).Children(func() {
					ui.Text(c, label).Font(Mono).FontSize(13).LineHeight(1.45).TextColor(k.Ink).Wrap().Width(w - 23)
					// MyGo sets mono a pixel lower in its line than Chrome: drawn one up.
					ui.Text(c, detail).Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Dim).Wrap().Width(w-23).Translate(0, -1)
					if pinned {
						env := "COOKREW_MAGPIE"
						if name == "magpieRemote" {
							env = "COOKREW_MAGPIE_REMOTE"
						}
						ui.Text(c, "Set by "+env+" when Cookrew started.").Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Dim).Wrap().Width(w - 23)
					}
				})
			})
			if !off {
				tapFeel(row.OnClick(func() { s.changeMagpieSwitch(name, !checked) }), k.Ink, 0)
			}
		}
		check("magpie", "Use Magpie", "Route agents’ models through Magpie: one place for every subscription, API key and routing group. Off: every agent runs on its own sign-in, and Cookrew shows no Magpie way in.", g.magpieOn(), false)
		remoteNote := "Connect a Magpie running on another computer you own and use its accounts, or share this one with your devices, each with its own key and daily cap."
		if !g.magpieOn() {
			remoteNote = "Turn on Magpie first."
		}
		check("magpieRemote", "Use another computer’s Magpie (Magpie remote)", remoteNote, g.remoteOn(), !g.magpieOn())
		if g.magpieOn() {
			// .mg-configure: wrapped, 10 apart — the press, then its note on its own line.
			ui.Column(c).Width(w).Gap(9).AlignItems(ui.Start).Children(func() {
				frFix(c, k, "Open Magpie settings", "Open Magpie settings", !installed || g.pageBusy, s.openMagpieSettings).Margin(1, 0, 0, 0)
				note := "Magpie’s own settings page opens in a browser card here: accounts, keys, routing groups and Remote magpie."
				if !installed {
					note = "Magpie is not installed yet."
				}
				ui.Text(c, note).Font(Mono).FontSize(10.83).LineHeight(1.45).TextColor(k.Ink).Wrap().Width(w)
			})
		}
		ui.Text(c, "Applies at once: the next agent and this screen follow it.").Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).Wrap().Width(w)
		if g.liveProblem != "" {
			routeBad(c, k, g.liveProblem, w)
		}
	})
}

var p1Tick, _ = ui.ParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 13 13" width="13" height="13"><path d="M3.2 6.8l2.3 2.3 4.4-4.6" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`))

// p1Checkbox is Chrome's own checkbox at 13px: 3 down, accent blue with a white
// tick when on, white in a grey 1px line when off; dimmed when it cannot change.
func p1Checkbox(c *ui.Context, k Ink, on, disabled bool) {
	b := ui.Box(c).Size(13, 13).Margin(3, 0, 0, 0).Radius(k.R(2))
	if on {
		b.Background(ui.Hex("#0075ff")).Children(func() { ui.Image(c, p1Tick).Size(13, 13) })
	} else {
		b.Background(ui.RGB(255, 255, 255)).Border(1, ui.Hex("#767676"))
	}
	if disabled {
		b.Opacity(.5)
	}
}
