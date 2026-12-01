package app

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Launch settings (LaunchSettingsSheet.tsx): this computer's start-up choices,
// a draft saved together, then the Magpie switches, which save themselves
// (MagpieSwitches.tsx, sheet variant), then the account's devices
// (SheetDevices.tsx).

const (
	defaultRegistry    = "https://api.cookrew.dev"
	defaultMultiplexer = "herdr"
)

var launchEnv = map[string]string{
	"registry": "COOKREW_REGISTRY", "interactiveBrowser": "COOKREW_INTERACTIVE_BROWSER", "multiInstance": "COOKREW_MULTI_INSTANCE",
	"multiplexer": "COOKREW_MULTIPLEXER", "magpie": "COOKREW_MAGPIE", "magpieRemote": "COOKREW_MAGPIE_REMOTE",
}

var launchFailure = map[string]string{
	"invalid-registry": "Use an https address.",
	"invalid-choice":   "That choice is not one Cookrew can use.",
	"signed-in":        "Sign out first: your session belongs to the registry you signed in at.",
	"write-failed":     "The settings could not be saved. Nothing changed.",
	"not-owner":        "Only the app’s own window can change these.",
}

type launchSheet struct {
	status   *source.LaunchStatus
	draft    source.LaunchChoices
	busy     bool
	saved    bool
	advanced bool
	err      string
	details  map[string]bool
	devices  sheetDevices
}

func (l *launchSheet) pinned(key string) bool { return slices.Contains(l.status.Pinned, key) }

// changed is changedKeys: the saved keys the draft moved.
func (l *launchSheet) changed() int {
	v, d := l.status.Values, l.draft
	n := 0
	for _, moved := range []bool{v.Registry != d.Registry, v.InteractiveBrowser != d.InteractiveBrowser, v.MultiInstance != d.MultiInstance, v.Multiplexer != d.Multiplexer} {
		if moved {
			n++
		}
	}
	return n
}

// movesHost: a direct host has nothing to move, its agents ended with the last run.
func (l *launchSheet) movesHost() bool {
	return !l.pinned("multiplexer") && l.status.Running.Multiplexer != "direct" && l.draft.Multiplexer != l.status.Running.Multiplexer
}

func (l *launchSheet) edit() { l.saved, l.err = false, "" }

// reset puts the draft back to a fresh install's, keeping what a variable or the session holds.
func (l *launchSheet) reset() {
	if !l.pinned("registry") && !l.status.SignedIn {
		l.draft.Registry = defaultRegistry
	}
	if !l.pinned("interactiveBrowser") {
		l.draft.InteractiveBrowser = true
	}
	if !l.pinned("multiInstance") {
		l.draft.MultiInstance = true
	}
	if !l.pinned("multiplexer") {
		l.draft.Multiplexer = defaultMultiplexer
	}
	l.edit()
}

func (s *Store) openLaunchSettings() {
	api, ok := s.src.(source.LaunchSettings)
	if !ok {
		return
	}
	s.moreOpen = false
	l := &launchSheet{details: map[string]bool{}}
	s.launch = l
	s.readModelGuide()
	s.readSheetDevices(l)
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		st, err := api.LaunchStatus(ctx)
		s.update(func() {
			if s.launch != l {
				return
			}
			// Nothing to show: closing leaves the row able to try again.
			if err != nil || st == nil {
				s.launch = nil
				return
			}
			l.status, l.draft = st, st.Values
			l.advanced = false
		})
	}()
}

func (s *Store) saveLaunch(l *launchSheet) {
	api, ok := s.src.(source.LaunchSettings)
	if !ok || l.busy {
		return
	}
	l.busy, l.err = true, ""
	draft := l.draft
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		st, err := api.SaveLaunch(ctx, draft)
		s.update(func() {
			l.busy = false
			if err == nil {
				l.status, l.draft, l.saved = st, st.Values, true
				return
			}
			var refused *source.LaunchRefused
			l.err = launchFailure["write-failed"]
			if errors.As(err, &refused) && launchFailure[refused.Reason] != "" {
				l.err = launchFailure[refused.Reason]
			}
			l.advanced = true
		})
	}()
}

func lsHint(c *ui.Context, k Ink, text string, w float32) {
	// .ls-sheet .ls-row .gs-hint: 11.5px over 1.4.
	ui.Text(c, text).Font(Sans).FontSize(11.5).LineHeight(1.39).TextColor(k.Muted).Wrap().Width(w)
}

// lsSection is launch-section.tsx: a title and when it applies.
func lsSection(c *ui.Context, k Ink, title, when string, w float32) {
	// .ls-sec: margin 16px 0 6px, its name 600 10px mono, its badge 9.5.
	ui.Row(c).Width(w).Margin(16, 0, 6, 0).Gap(10).AlignItems(ui.Center).Children(func() {
		ui.Text(c, Caps(title)).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.Muted)
		if when != "" {
			ui.Box(c).Grow(1)
			ui.Box(c).Padding(1, 6).Border(1, k.Hair2).Children(func() {
				ui.Text(c, when).Font(Mono).FontSize(9.5).TextColor(k.InkSoft).NoWrap()
			})
		}
	})
}

func lsPinned(c *ui.Context, k Ink, key string, w float32) {
	lsHint(c, k, "Set by "+launchEnv[key]+" for this launch. Start Cookrew without it to change this here.", w)
}

// lsMore is a folded Details line.
func (l *launchSheet) lsMore(c *ui.Context, k Ink, key, text string, w float32) {
	arrow := "▸ "
	if l.details[key] {
		arrow = "▾ "
	}
	ui.Text(c, arrow+"Details").Font(Mono).FontSize(10.5).TextColor(k.InkSoft).Label(key + " details").OnClick(func() { l.details[key] = !l.details[key] })
	if l.details[key] {
		lsHint(c, k, text, w)
	}
}

// lsSwitch is .ls-row with .ls-toggle: the label, a switch on the right; the whole row flips it.
func lsSwitch(c *ui.Context, k Ink, key, label string, on, disabled bool, toggle func(bool), w float32) {
	row := ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Key("launch-" + key).Label(label).Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(13.5).FontWeight(600).TextColor(k.Ink).Grow(1)
		track, knob := k.Paper2, float32(2)
		if on {
			track, knob = k.Gold, 18
		}
		ui.Box(c).Size(36, 20).Radius(10).Background(track).Border(1.5, k.Rule).Children(func() {
			ui.Box(c).Absolute().Left(knob).Top(2).Size(13, 13).Radius(7).Background(k.Card).Border(1.5, k.Rule)
		})
	})
	if disabled {
		row.Opacity(0.5)
	} else {
		row.OnClick(func() { toggle(!on) })
	}
}

func (s *Store) launchSettingsView(c *ui.Context, k Ink, w, h float32) {
	l := s.launch
	closeIt := func() { s.launch = nil }
	if s.modelGuide.page == "" && c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	if l.status == nil {
		return
	}
	// .gs-sheet.gs-small.cr-sheet.ls-sheet: min(460px, 100%), padding 22px 24px
	// (nothing under the foot), a 2px frame and the house's 4px shadow.
	pw := min(float32(460), w-32)
	inner := pw - 50
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(110).Padding(16).Background(ui.RGB(45, 42, 32).Alpha(.35)).
		AlignItems(ui.Center).OnClick(closeIt).Children(func() {
		ui.Scroll(c).Width(pw).MaxHeight(h-32).Background(k.Card).Border(2, k.Rule).Shadow(4, 4, 0, 0, k.Rule).
			OnClick(func() {}).Label("Launch settings").Children(func() {
			ui.Column(c).Width(pw-4).Padding(22, 24, 0, 24).Gap(6).Children(func() {
				ui.Row(c).Width(inner).AlignItems(ui.Center).Children(func() {
					ui.Text(c, Caps("Launch settings")).Font(Mono).FontSize(11).LetterSpacing(0.88).TextColor(k.Ink).Grow(1)
					routeBtn(c, k, "✕", false, false, closeIt).Label("Close")
				})
				lsSection(c, k, "This computer", "On next start", inner)
				l.hostRow(c, k, inner)
				l.toggleRow(c, k, "multiInstance", "Run workspaces independently", &l.draft.MultiInstance,
					"Each workspace keeps its own address, and served crews keep answering.",
					"One workspace at a time: the one you leave is dropped, its agents keep running.",
					"Off: Cookrew holds one workspace at a time and drops the one you leave, though agents there keep running. Workspaces lose their own addresses, served crews stop answering, and a phone that switches workspace moves this window too.", inner)
				l.toggleRow(c, k, "interactiveBrowser", "Run pages in Chrome", &l.draft.InteractiveBrowser,
					"Pages keep running in a background Chrome, and a phone can use them live.",
					"Pages live in this window, and a phone sees pictures of them.",
					"On: pages run in a background Chrome, keep going in workspaces you are not in, and a phone can watch and use them live. Off: pages live in this window, and a phone only sees pictures of them. Needs Chrome, Chromium or Edge; without one this stays off.", inner)
				l.advancedRow(c, k, inner)
				lsSection(c, k, "Magpie", "Right away", inner)
				s.magpieSheetSwitches(c, k, l, inner)
				s.sheetDevicesView(c, k, l, inner)
				l.foot(c, k, s, inner)
			})
		})
	})
}

func (l *launchSheet) hostRow(c *ui.Context, k Ink, w float32) {
	hosts := []string{"herdr", "tmux", "direct"}
	if !slices.Contains(hosts, l.draft.Multiplexer) {
		hosts = append(hosts, l.draft.Multiplexer)
	}
	held := l.pinned("multiplexer")
	ui.Row(c).Width(w).Gap(6).AlignItems(ui.Center).Children(func() {
		ui.Text(c, "Terminal host").Font(Sans).FontSize(13.5).FontWeight(600).TextColor(k.Ink).Grow(1)
		for _, host := range hosts {
			label := host
			if host == "direct" {
				label = "Direct"
			}
			bg, border := k.Paper2, k.Hair2
			if l.draft.Multiplexer == host {
				bg, border = k.Gold, k.Rule
			}
			b := ui.Box(c).Padding(3, 9).Background(bg).Border(1.5, border).Label("Terminal host " + label).Children(func() {
				ui.Text(c, label).Font(Mono).FontSize(11).TextColor(k.Ink).NoWrap()
			})
			if held {
				b.Opacity(0.5)
			} else {
				b.OnClick(func() { l.draft.Multiplexer = host; l.edit() })
			}
		}
	})
	if l.draft.Multiplexer == "direct" {
		lsHint(c, k, "Agents end when Cookrew quits or its window closes.", w)
	} else {
		lsHint(c, k, "Agents outlive the app. Tried first; if it is not installed, Cookrew falls back to the next one.", w)
	}
	if l.movesHost() {
		ui.Text(c, "After a restart, each agent moves when its workspace next opens: it is stopped on the old host and resumed on this one, so a turn in progress is lost. Other terminals stay on the old host, and a new one starts beside them.").
			Font(Sans).FontSize(12).TextColor(k.Ink).Wrap().Width(w-16).Padding(6, 8).Background(k.Paper2).Border(1, k.Gold)
	}
	if held {
		lsPinned(c, k, "multiplexer", w)
	}
}

func (l *launchSheet) toggleRow(c *ui.Context, k Ink, key, label string, value *bool, on, off, more string, w float32) {
	lsSwitch(c, k, key, label, *value, l.pinned(key), func(v bool) { *value = v; l.edit() }, w)
	if *value {
		lsHint(c, k, on, w)
	} else {
		lsHint(c, k, off, w)
	}
	l.lsMore(c, k, key, more, w)
	if l.pinned(key) {
		lsPinned(c, k, key, w)
	}
}

func (l *launchSheet) advancedRow(c *ui.Context, k Ink, w float32) {
	arrow := "▸ "
	if l.advanced {
		arrow = "▾ "
	}
	host := strings.TrimPrefix(strings.TrimPrefix(l.draft.Registry, "https://"), "http://")
	ui.Row(c).Width(w).Gap(8).Margin(6, 0, 0, 0).AlignItems(ui.Center).Label("Advanced").OnClick(func() { l.advanced = !l.advanced }).Children(func() {
		ui.Text(c, arrow+"Advanced").Font(Mono).FontSize(10.5).TextColor(k.InkSoft).Grow(1)
		ui.Text(c, host).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
	})
	if !l.advanced {
		return
	}
	held := l.pinned("registry") || l.status.SignedIn
	ui.Text(c, "Registry").Font(Sans).FontSize(13.5).FontWeight(600).TextColor(k.Ink)
	ui.TextInputBase(c.Key("launch-registry"), &l.draft.Registry).Label("Registry").Font(Mono).FontSize(12).TextColor(k.Ink).
		Background(k.Paper2).Border(1, k.Hair2).Padding(6, 8).Width(w).Disabled(held).OnChange(l.edit)
	lsHint(c, k, "Your account, phones reaching you from anywhere, and served crews all go through it.", w)
	if l.status.SignedIn {
		lsHint(c, k, "Sign out to change this: your session belongs to this registry.", w)
	}
	if l.pinned("registry") {
		lsPinned(c, k, "registry", w)
	}
	ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, "Put these back to what a fresh install uses.").Font(Sans).FontSize(12).TextColor(k.Muted).Grow(1)
		routeBtn(c, k, "Use defaults", false, l.busy, l.reset)
	})
}

// foot is sticky at the sheet's foot, there only while it has something to say.
func (l *launchSheet) foot(c *ui.Context, k Ink, s *Store, w float32) {
	n := l.changed()
	settled := n == 0 && (l.saved || l.status.Restart)
	if n == 0 && l.err == "" && !settled {
		return
	}
	ui.Row(c).Width(w).Margin(10, 0, 0, 0).Padding(8, 10).Gap(8).Background(k.Paper2).Border(1.5, k.Rule).AlignItems(ui.Center).Children(func() {
		switch {
		case l.err != "":
			ui.Text(c, l.err).Font(Sans).FontSize(12).TextColor(routeRose).Wrap().Grow(1)
		case n > 0:
			word := "changes"
			if n == 1 {
				word = "change"
			}
			ui.RichText(c, ui.Span{Text: strconv.Itoa(n) + " " + word, Font: Sans, Size: 12.5, Weight: 700, Color: k.Ink},
				ui.Span{Text: " · on next start", Font: Sans, Size: 12.5, Color: k.Muted}).Grow(1)
		case l.status.Restart:
			ui.Text(c, "Saved. Restart Cookrew to use these.").Font(Sans).FontSize(12.5).TextColor(k.Ink).Grow(1)
		default:
			ui.Text(c, "Saved.").Font(Sans).FontSize(12.5).TextColor(k.Ink).Grow(1)
		}
		if n > 0 {
			routeBtn(c, k, "Discard", false, l.busy, func() { l.draft = l.status.Values; l.edit() })
			label := "Save"
			if l.movesHost() {
				label = "Save and move agents"
			}
			routeBtn(c, k, label, true, l.busy, func() { s.saveLaunch(l) })
		}
	})
}

// magpieSheetSwitches is MagpieSwitches' sheet variant, on the guide's state.
func (s *Store) magpieSheetSwitches(c *ui.Context, k Ink, l *launchSheet, w float32) {
	g := &s.modelGuide
	if g.live == nil || g.live.Values == nil {
		return
	}
	on, remote := g.live.Values.Magpie, g.remoteOn()
	pinned := func(key string) bool { return slices.Contains(g.live.Pinned, key) }
	lsSwitch(c, k, "magpie", "Use Magpie", on, g.liveBusy || pinned("magpie"), func(v bool) { s.changeMagpieSwitch("magpie", v) }, w)
	if on {
		lsHint(c, k, "Agents’ models go through Magpie: every subscription, key and routing group in one place.", w)
	} else {
		lsHint(c, k, "Every agent runs on its own sign-in.", w)
	}
	l.lsMore(c, k, "magpie", "Route agents’ models through Magpie: one place for every subscription, API key and routing group. Off: every agent runs on its own sign-in, and Cookrew shows no Magpie way in.", w)
	if pinned("magpie") {
		lsHint(c, k, "Set by COOKREW_MAGPIE when Cookrew started.", w)
	}
	lsSwitch(c, k, "magpieRemote", "Use another computer’s Magpie", remote, g.liveBusy || !on || pinned("magpieRemote"), func(v bool) { s.changeMagpieSwitch("magpieRemote", v) }, w)
	if on {
		lsHint(c, k, "Use the models on another computer you own, or share this one’s, each with its own key and daily cap.", w)
		l.lsMore(c, k, "magpieRemote", "Connect a Magpie running on another computer you own and use its accounts, or share this one with your devices, each with its own key and daily cap.", w)
	} else {
		lsHint(c, k, "Turn on Magpie first.", w)
	}
	if pinned("magpieRemote") {
		lsHint(c, k, "Set by COOKREW_MAGPIE_REMOTE when Cookrew started.", w)
	}
	if on {
		ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, "Magpie settings").Font(Sans).FontSize(13.5).FontWeight(600).TextColor(k.Ink).Grow(1)
			label := "Open"
			if g.pageBusy {
				label = "Opening…"
			}
			routeBtn(c, k, label, false, g.pageBusy, s.openMagpieSettings).Label("Open Magpie settings")
		})
		lsHint(c, k, "Accounts, keys, routing groups and Remote magpie, in a browser card here.", w)
	}
	if g.pageProblem != "" {
		routeBad(c, g.pageProblem, w)
	}
	if g.liveProblem != "" {
		routeBad(c, g.liveProblem, w)
	}
}
