package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// PAIR AN APPLE WATCH (WatchPairSheet.tsx): one code, anywhere — the account's
// join code — or six digits on this network. Ask → code | digits → done, and
// on done the six words (WatchSealWords.tsx) for a watch whose key waits.

const watchClaimPoll = 1500 * time.Millisecond

// m13Sheets is M13's state on the Store: the watch sheet, its More rows, the
// six words, another computer's words, and the sandbox share.
type m13Sheets struct {
	watch *watchPair
	row   watchRowState
	seal  watchSealState
	peers peerSealState
	share *sandboxShare
	// sealAsk: turning sealed only on is asked first (SealedOnlyRow · window.confirm).
	sealAsk bool
}

type watchPair struct {
	stage     string // ask, code, digits, done
	code      string
	expiresAt float64
	seen      float64
	digits    *watchCodeView
	opened    *watchStateView
	unread    bool
	password  string
	busy      bool
	err       string
	over      bool
	sealing   bool // the six words' poll is running
}

func (s *Store) watchSource() (source.Watch, bool) {
	w, ok := s.src.(source.Watch)
	return w, ok
}

// watchPlatform: the desktop's own; on a page, what the machine said.
func (s *Store) watchPlatform(said string) string {
	_, remote := s.src.(*source.Remote)
	if p := hostPlatformOf(remote); p != "" {
		return p
	}
	return said
}

// openWatchPair opens the sheet; over: from the new-device sheet (it stands above it).
func (s *Store) openWatchPair(over bool) {
	w, ok := s.watchSource()
	if !ok {
		return
	}
	s.moreOpen = false
	p := &watchPair{stage: "ask", over: over}
	s.m13.watch = p
	later(s, 15*time.Second, w.WatchState, func(raw json.RawMessage, err error) {
		var st watchStateView
		if err != nil || json.Unmarshal(raw, &st) != nil {
			p.unread = true
			return
		}
		p.opened = &st
	})
}

func (s *Store) closeWatchPair() {
	s.m13.watch = nil
	// The More rows read again: the watch may be paired now (WatchPairRow's effect re-runs on open).
	s.m13.row.read = false
}

func (s *Store) watchAsk(p *watchPair, platform string) {
	w, _ := s.watchSource()
	canMint := p.opened != nil && p.opened.Sealed && p.opened.Account != "none"
	needsPassword := canMint && p.opened.Account == "password"
	if p.busy || !canMint || (needsPassword && p.password == "") || w == nil {
		return
	}
	p.busy, p.err = true, ""
	password := p.password
	later(s, 30*time.Second, func(ctx context.Context) (json.RawMessage, error) { return w.WatchInvite(ctx, password) }, func(raw json.RawMessage, err error) {
		p.busy = false
		p.password = ""
		var a watchInviteView
		if err != nil || json.Unmarshal(raw, &a) != nil {
			p.err = inviteRefusal("unknown", nil, platform)
			return
		}
		if !a.OK {
			p.err = inviteRefusal(a.Reason, a.Message, platform)
			return
		}
		p.stage, p.code, p.expiresAt, p.seen = "code", a.Code, a.ExpiresAt, a.Claims
		s.pollWatchClaim(p)
	})
}

func (s *Store) watchDigits(p *watchPair, platform string) {
	w, _ := s.watchSource()
	if w == nil {
		return
	}
	p.err = ""
	later(s, 15*time.Second, w.WatchCode, func(raw json.RawMessage, err error) {
		var code watchCodeView
		if err != nil || json.Unmarshal(raw, &code) != nil {
			p.err = inviteRefusal("unknown", nil, platform)
			return
		}
		p.stage, p.digits, p.expiresAt, p.seen = "digits", &code, code.ExpiresAt, code.Claims
		s.pollWatchClaim(p)
	})
}

// pollWatchClaim asks every 1.5s whether the watch has arrived, while the
// code stands and this sheet is the one open (useClaimed).
func (s *Store) pollWatchClaim(p *watchPair) {
	stage, expiresAt := p.stage, p.expiresAt
	time.AfterFunc(watchClaimPoll, func() {
		s.update(func() {
			if s.m13.watch != p || p.stage != stage || p.expiresAt != expiresAt {
				return
			}
			if _, ok := timeLeft(expiresAt, nowMs()); !ok {
				return
			}
			w, _ := s.watchSource()
			later(s, 10*time.Second, w.WatchState, func(raw json.RawMessage, err error) {
				var st watchStateView
				if s.m13.watch != p || p.stage != stage || p.expiresAt != expiresAt {
					return
				}
				if err == nil && json.Unmarshal(raw, &st) == nil && watchClaimed(st, p.seen, expiresAt, nowMs()) {
					p.stage = "done"
					return
				}
				s.pollWatchClaim(p)
			})
		})
	})
}

func (s *Store) watchPairView(c *ui.Context, k Ink, w, h float32) {
	p := s.m13.watch
	platform := ""
	if p.opened != nil {
		platform = p.opened.Platform
	}
	platform = s.watchPlatform(platform)
	if c.Shortcut(0, ui.KeyEscape) {
		s.closeWatchPair()
		return
	}
	title := "Pair an Apple Watch"
	if p.stage == "done" {
		title = "Apple Watch paired"
	}
	// .gs-sheet.gs-small.cr-sheet: 420 wide, the ink theme's paper card (P1's kit).
	p1SheetFrame(c, k, w, h, 420, "Pair an Apple Watch", func() { p1HeadTitle(c, k, title) }, func(inner float32) {
		// What comes with a read keeps its place before the buttons (steady.go).
		if p.unread {
			gsPasteError(c, k, inviteRefusal("unknown", nil, platform), inner)
		} else {
			steadyGap(c)
		}
		switch p.stage {
		case "ask":
			s.watchAskPane(c, k, p, platform, inner)
		case "code":
			s.watchCodePane(c, k, p, inner)
		case "digits":
			s.watchDigitsPane(c, k, p, inner)
		case "done":
			s.watchSealWords(c, k, inner)
			p1Consequence(c, k, machineCopy("You can forget it from ⋯ on this Mac or on the watch.", platform), inner)
			watchFoot(c, func() { p1Btn(c, k, "DONE", "primary", false, s.closeWatchPair) })
		}
	}, s.closeWatchPair)
}

// watchFoot is .gs-sheet-foot: 18 above, the verbs at the right, 10 apart.
func watchFoot(c *ui.Context, buttons func()) {
	ui.Row(c).FillWidth().Justify(ui.End).Gap(10).AlignItems(ui.Center).Margin(18, 0, 0, 0).Children(buttons)
}

// watchSub is .cr-sheet .gs-sub: 12px in ink-soft, wrapping, no margins.
func watchSub(c *ui.Context, k Ink, text string, w float32) {
	p1Sub(c, k, text).Wrap().Width(w)
}

func (s *Store) watchAskPane(c *ui.Context, k Ink, p *watchPair, platform string, inner float32) {
	account, sealed := "", false
	if p.opened != nil {
		account, sealed = p.opened.Account, p.opened.Sealed
	}
	canMint := sealed && p.opened != nil && account != "none"
	needsPassword := canMint && account == "password"
	ready := !p.busy && canMint && (!needsPassword || p.password != "")
	switch {
	case account == "none":
		p1Consequence(c, k, machineCopy("A watch reaches this Mac from anywhere through your account.", platform)+" Without one, it only works on this network.", inner)
	case !sealed:
		p1Consequence(c, k, inviteRefusal("not_sealed", nil, platform), inner)
	default:
		p1Consequence(c, k, "It joins your account and works your agents from anywhere: it reads and answers them, starts new ones in any workspace, and taps and types in their browser pages.", inner)
	}
	if needsPassword {
		accountLabel(c, k, "Password")
		if accountField(c, k, "watch-pair-password", "Password", "", &p.password, true, p.busy).Width(inner).Submitted() {
			s.watchAsk(p, platform)
		}
	} else {
		// The label and the field come when watchState says the account has a password.
		steadyGap(c)
		steadyGap(c)
	}
	if p.err != "" {
		gsPasteError(c, k, p.err, inner)
	} else {
		steadyGap(c)
	}
	watchFoot(c, func() {
		p1Btn(c, k, "USE SIX DIGITS", "ghost", p.busy, func() { s.watchDigits(p, platform) })
		if canMint {
			label := "GET A CODE"
			if p.busy {
				label = "ASKING…"
			}
			p1Btn(c, k, label, "primary", !ready, func() { s.watchAsk(p, platform) })
		}
	})
}

// watchLeft is useTimeLeft: drawn again every second while the code stands.
func watchLeft(c *ui.Context, expiresAt float64) (string, bool) {
	left, ok := timeLeft(expiresAt, nowMs())
	if ok {
		c.After(time.Second)
	}
	return left, ok
}

// joinCodeText is .cr-acct-joincode in the ink theme: pixel 22 at .22em, centred, 10 under.
func joinCodeText(c *ui.Context, k Ink, code string, inner float32) {
	ui.Box(c).Width(inner).Height(29).Margin(10, 0, 0, 0).Padding(0, 0, 2, 0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, code).Font(Mono).FontSize(22).LetterSpacing(4.84).TextColor(k.Ink).NoWrap()
	})
}

func (s *Store) watchCodePane(c *ui.Context, k Ink, p *watchPair, inner float32) {
	left, ok := watchLeft(c, p.expiresAt)
	if !ok {
		p1Consequence(c, k, "That code ran out.", inner)
		watchFoot(c, func() { p1Btn(c, k, "GET A NEW CODE", "primary", false, func() { p.stage = "ask" }) })
		return
	}
	watchSub(c, k, "Type this on the watch.", inner)
	joinCodeText(c, k, p.code, inner)
	p1Hint(c, k, left+" left · works once · waiting for the watch…", inner)
}

func (s *Store) watchDigitsPane(c *ui.Context, k Ink, p *watchPair, inner float32) {
	left, ok := watchLeft(c, p.digits.ExpiresAt)
	if !ok {
		watchFoot(c, func() { p1Btn(c, k, "START AGAIN", "primary", false, func() { p.stage = "ask" }) })
		return
	}
	watchSub(c, k, "Only on this network. Type the address, then the digits, on the watch.", inner)
	joinCodeText(c, k, spacedCode(p.digits.Code), inner)
	address, has, _ := watchAddress(p.digits.Bases)
	if !has {
		address = "no address"
	}
	p1Hint(c, k, address+" · "+left+" left", inner)
}
