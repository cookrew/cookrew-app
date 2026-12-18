package app

import (
	"encoding/json"
	"strings"

	"github.com/egoist/mygo/ui"
)

// LockScreen.tsx (D5), and where M02's surfaces sit over the window
// (AccountSurface.tsx): the security sheet, the account-password ask over the
// sheets, and the lock LAST and over everything — a lock drawn under a sheet
// is not a lock.

// securityState is M02's part of the account model.
type securityState struct {
	security        *securityCard // the sheet shown once right after an account is created here
	securityProblem string
	securityResume  *resumeState
	askPassword     *accountPasswordAsk
	passwordLater   bool
	lock            *lockState
	reauth          reauthGate
}

// sheetSecurity is M02's part of the profile sheet.
type sheetSecurity struct {
	sec        *securityCard
	secProblem string
	resume     *resumeState
	climb      *ladderCard // the sign-in sheet's ladder (AccountSheet.tsx)
}

type lockState struct {
	password      string
	outcome       *lockAnswer
	busy          bool
	names         []string
	namesFor      int
	rescue        *string
	rescueProblem string
	// touching: a Touch ID sheet is up. It never holds the password field or UNLOCK.
	touching bool
	// touchAsked: the sheet was raised on its own for this sight of the lock; the
	// window coming back to the front (SetWindowFocused) asks again.
	touchAsked bool
}

// securityOverlays draws M02's window-level surfaces; called last in View.
func (s *Store) securityOverlays(c *ui.Context, k Ink, w, h float32) {
	a := &s.account
	if a.security != nil && a.status.Username != "" && !a.status.Locked {
		s.securitySheet(c, k, w, h)
	}
	if p := a.sheet; p != nil && p.sec != nil && p.sec.totp != nil && !a.status.Locked {
		s.totpSheetView(c, k, w, h, p.sec)
	}
	if sec := a.security; sec != nil && sec.totp != nil && !a.status.Locked {
		s.totpSheetView(c, k, w, h, sec)
	}
	if a.read && shouldAskAccountPassword(a.status, a.passwordLater) {
		s.accountPasswordView(c, k, w, h)
	}
	if a.status.Locked && a.status.Username != "" {
		s.lockScreen(c, k, w, h)
	} else {
		a.lock = nil
	}
	s.reauthOverlay(c, k, w, h)
}

// securitySheet is AccountSurface's 'security' sheet: the way back above the card, then DONE.
func (s *Store) securitySheet(c *ui.Context, k Ink, w, h float32) {
	a := &s.account
	closeIt := func() {
		if a.security.trip {
			s.cancelAccountBrowser()
		}
		a.security, a.securityProblem = nil, ""
	}
	if a.security.totp == nil && c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	// AccountSurface's own sheet: a .gs-small with no head (it is not dismissed by
	// its scrim), the way back above the card when the session ended, the
	// card 6 down (its own margin), and .gs-sheet-foot with DONE.
	p1SheetFrameHead(c, k, w, h, 420, 0, lit("AccountSurface.tsx", "Security"), nil, func(inner float32) {
		if a.status.SessionExpired {
			s.resumeView(c, k, inner, &a.securityResume)
		}
		ui.Column(c).Width(inner).Margin(6, 0, 0, 0).Children(func() {
			s.securityCardView(c, k, inner, a.security, &a.securityProblem, closeIt)
		})
		ui.Row(c).Width(inner).Margin(18, 0, 0, 0).Gap(10).Justify(ui.End).AlignItems(ui.Center).Children(func() {
			p1Btn(c, k, lit("AccountSurface.tsx", "DONE"), "ghost", false, closeIt)
		})
	}, nil)
}

func (s *Store) lockScreen(c *ui.Context, k Ink, w, h float32) {
	a := &s.account
	status := a.status
	if a.lock == nil {
		a.lock = &lockState{}
	}
	l := a.lock
	s.lockNames(l)
	passcode := status.UnlockBy == "passcode"
	word := lit("LockScreen.tsx", "password")
	if passcode {
		word = lit("LockScreen.tsx", "passcode or account password")
		if status.Passwordless {
			word = lit("LockScreen.tsx", "passcode")
		}
	}
	unlocked := func() {
		waiting := status.Requests
		// Open now, not at the next status read: a lock still drawn until then would
		// raise the finger a second time.
		a.lock, a.status.Locked = nil, false
		s.refreshAccount()
		// D13: the lock said a device was waiting; unlocking lands on it.
		if waiting > 0 {
			s.openAccountTab(tabRequests)
		}
	}
	unlock := func() {
		if l.busy || l.password == "" {
			return
		}
		l.busy = true
		s.accountCall("unlock", []any{l.password}, func(data []byte, err error) {
			l.busy = false
			if err != nil {
				return // console.error in the renderer; the field stays
			}
			var answer lockAnswer
			if json.Unmarshal(data, &answer) != nil {
				return
			}
			l.outcome, l.password = &answer, ""
			if answer.OK != nil && *answer.OK {
				unlocked()
			}
		})
	}
	line, waiting := lockNote(l.outcome, status.Requests, l.names, status.PasswordPending)
	fieldLabel := lit("LockScreen.tsx", "Password")
	if passcode {
		fieldLabel = lit("LockScreen.tsx", "Passcode")
	}
	// .cr-acct-lock: the ink veil at .86 over everything, above the sheets (200).
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(200).Background(ui.RGB(45, 42, 32).Alpha(.86)).AlignItems(ui.Center).Justify(ui.Center).OnClick(func() {}).Children(func() {
		cw := min(float32(340), w-24)
		inner := cw - 48
		// .cr-acct-lockcard, re-dressed by the ink theme: a paper card that lifts,
		// 26/24 in, its parts 12 apart and centred.
		ui.Column(c).Width(cw).Padding(26, 24).Gap(12).AlignItems(ui.Center).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).
			Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).
			Label(lit("LockScreen.tsx", "Cookrew is locked")).Children(func() {
			a.sheetAvatar.draw(c, k, status.AccountFace, 44)
			p1Title(c, k, "@"+strings.ToUpper(status.Username))
			ui.Text(c, line).Font(Sans).FontSize(12).LineHeight(1.25).TextColor(k.InkSoft).Wrap().Width(inner).TextAlign(ui.Center)
			if waiting != "" {
				// .cr-acct-lock-waiting: the same sentence, 600, in the card's ink.
				ui.Text(c, waiting).Font(Sans).FontSize(12).FontWeight(600).LineHeight(1.25).TextColor(k.InkSoft).Wrap().Width(inner).TextAlign(ui.Center)
			}
			in := accountField(c, k, "lock", fieldLabel, word, &l.password, true, false).Width(inner).AutoFocus()
			if in.Submitted() {
				unlock()
			}
			p1Btn(c, k, lit("LockScreen.tsx", "UNLOCK"), "primary", l.busy || l.password == "", unlock)
			if status.TouchID.On {
				// The finger first: the sheet comes up by itself while the window is in
				// front, so coming back is one touch, not a password.
				if !l.touchAsked && !s.m17.blurred {
					l.touchAsked = true
					s.lockTouchID(l, unlocked)
				}
				p1Btn(c, k, lit("LockScreen.tsx", "USE TOUCH ID"), "ghost", l.busy || l.touching, func() { s.lockTouchID(l, unlocked) })
			}
			if passcode && l.rescue == nil {
				acctBtn(c, k, cp("PROVIDER_COPY.CHOSEN_PASSCODE_FORGOT"), "ghost", false, func() { empty := ""; l.rescue = &empty })
			}
			if l.rescue != nil {
				s.lockRescue(c, k, inner, l, unlocked)
			}
		})
	})
}

// lockTouchID raises the Touch ID sheet once at a time; a pass opens the lock.
func (s *Store) lockTouchID(l *lockState, unlocked func()) {
	if l.touching {
		return
	}
	l.touching = true
	s.accountCall("unlockTouchId", nil, func(data []byte, err error) {
		l.touching = false
		var answer lockAnswer
		if err == nil && json.Unmarshal(data, &answer) == nil && answer.OK != nil && *answer.OK && s.account.lock == l {
			unlocked()
		}
	})
}

// lockRescue is the way back from a forgotten passcode: a recovery code, never the provider.
func (s *Store) lockRescue(c *ui.Context, k Ink, w float32, l *lockState, unlocked func()) {
	why := cp("PROVIDER_COPY.CHOSEN_PASSCODE_RESCUE_WHY")
	if s.account.status.Passwordless {
		why = cp("PROVIDER_COPY.CHOSEN_PASSCODE_RESCUE_WHY_NO_PASSWORD")
	}
	spend := func() {
		if l.busy || *l.rescue == "" {
			return
		}
		l.busy, l.rescueProblem = true, ""
		s.accountCall("rescueUnlock", []any{*l.rescue}, func(data []byte, err error) {
			l.busy = false
			r, err := readReply(data, err)
			switch {
			case err != nil:
				l.rescueProblem = lit("LockScreen.tsx", "That did not go through. Try again.")
			case r.ok():
				unlocked()
			default:
				l.rescueProblem = providerRefusal(r.Reason, r.Message)
			}
		})
	}
	ui.Text(c, why).Font(Sans).FontSize(12.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(w)
	in := accountField(c, k, "rescue", lit("LockScreen.tsx", "Recovery code"), lit("LockScreen.tsx", "recovery code"), l.rescue, false, false).Width(w)
	if in.Submitted() {
		spend()
	}
	accountAlert(c, k, l.rescueProblem, w)
	acctBtn(c, k, lit("LockScreen.tsx", "USE THIS CODE"), "ghost", l.busy || *l.rescue == "", spend)
}

// lockNames reads who is waiting, only while somebody is, and drops the list when nobody is.
func (s *Store) lockNames(l *lockState) {
	n := s.account.status.Requests
	if n <= 0 {
		l.names, l.namesFor = nil, 0
		return
	}
	if l.namesFor == n {
		return
	}
	l.namesFor = n
	s.accountCall("approvals", nil, func(data []byte, err error) {
		if err != nil || s.account.lock != l {
			return // the count-only sentence is still true
		}
		var list []struct{ DeviceName string }
		if json.Unmarshal(data, &list) == nil {
			l.names = l.names[:0]
			for _, r := range list {
				l.names = append(l.names, r.DeviceName)
			}
		}
	})
}
