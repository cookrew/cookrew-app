package app

import (
	"context"
	"errors"
	"slices"
	"strconv"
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
		ui.Text(c, k.caps(title)).Font(k.mono()).FontSize(10).LetterSpacing(k.track(1)).TextColor(k.Muted)
		if when != "" {
			ui.Box(c).Grow(1)
			ui.Box(c).Padding(1, 6).Border(1, k.Hair2).Children(func() {
				ui.Text(c, when).Font(k.mono()).FontSize(9.5).TextColor(k.InkSoft).NoWrap()
			})
		}
	})
}

func lsPinned(c *ui.Context, k Ink, key string, w float32) {
	lsHint(c, k, "Set by "+launchEnv[key]+" for this launch. Start Cookrew without it to change this here.", w)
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
