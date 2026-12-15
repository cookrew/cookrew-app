package app

import (
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// SecurityCard.tsx, FactorRows.tsx and security-actions.ts: the factor
// ladder, the recovery codes and the lock, in Profile → SECURITY and in the
// sheet shown once right after an account is created here.
//
// THIS BUILD HAS NO PLATFORM AUTHENTICATOR (no WebAuthn in MyGo), which is the
// renderer's own measured branch: ADD on the passkey row goes to the page
// (account:passkeyBrowser), and a registry without the page turns the row
// into the sentence that says where it does work.

const tabSecurity = "SECURITY"

// codesSettle: nobody dismisses the codes by reflex; the primary waits five seconds.
const codesSettle = 5 * time.Second

type securityCard struct {
	read      bool
	factors   *factorsView
	problem   string
	codes     []string
	codesAt   time.Time
	totp      *totpSheet
	elsewhere bool
	removing  *factorRow
	current   string
	busy      bool
	trip      bool // an act waits on a browser (useWatchedTrip)
	newPass   *newPasswordCard
	rev       uint64
	asked     bool
}

// securityFor is the card the open SECURITY tab draws, made on first sight.
func (s *Store) securityFor(p **securityCard) *securityCard {
	if *p == nil {
		*p = &securityCard{}
	}
	return *p
}

func (s *Store) readFactors(sec *securityCard) {
	a := &s.account
	if a.status.SessionExpired {
		return
	}
	sec.rev++
	rev := sec.rev
	s.accountCall("factors", nil, func(data []byte, err error) {
		if sec.rev != rev {
			return
		}
		sec.read = true
		r, err := readReply(data, err)
		switch {
		case err != nil:
			sec.problem = problemSentence("FACTORS", err)
		case r.ok():
			var f factorsView
			if json.Unmarshal(r.Value, &f) == nil {
				sec.factors = &f
			}
		default:
			sec.problem = refusedSentence("FACTORS", r.Reason, r.Message, a.status.Username)
		}
	})
}

// securityAct is security-actions.ts: the lock delay, LOCK NOW and "I saved them".
func (s *Store) securityAct(channel string, args []any, doing string, onProblem func(string)) {
	s.accountCall(channel, args, func(data []byte, err error) {
		r, err := readReply(data, err)
		switch {
		case err != nil:
			onProblem(problemSentence(doing, err))
		case r.ok():
			s.takeStatus(r.Value)
		default:
			onProblem(refusedSentence(doing, r.Reason, r.Message, ""))
		}
	})
}

// takeStatus applies an AccountStatus a call answered with, as onStatus does.
func (s *Store) takeStatus(raw json.RawMessage) {
	var next source.AccountStatus
	if json.Unmarshal(raw, &next) == nil && raw != nil && string(raw) != "null" {
		s.applyAccountStatus(next)
	}
}

// securityCardView is SecurityCard; problem is the parent's (the lock, the codes file), closeIt is LOCK NOW's `after`.
func (s *Store) securityCardView(c *ui.Context, k Ink, w float32, sec *securityCard, problem *string, closeIt func()) {
	status := s.account.status
	username := status.Username
	if !sec.asked && s.account.read {
		sec.asked = true
		s.readFactors(sec)
	}
	onProblem := func(sentence string) { *problem = sentence }
	codesSaved := func() { s.securityAct("codesSaved", nil, "SAVE_CODES", onProblem) }

	if sec.codes != nil {
		settled := time.Since(sec.codesAt) >= codesSettle
		if !settled {
			c.After(time.Until(sec.codesAt.Add(codesSettle)))
		}
		ui.Column(c).Width(w).Gap(8).Label(lit("SecurityCard.tsx", "Recovery codes")).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, lit("SecurityCard.tsx", "Recovery codes")).Font(k.face()).FontSize(17).TextColor(k.Ink)
				ui.Text(c, cp("ACCOUNT_COPY.CODES_EACH")).Font(Sans).FontSize(12).TextColor(k.Muted)
			})
			ui.Row(c).Width(w).Wrap().Gap(6).Children(func() {
				for _, code := range sec.codes {
					ui.Text(c, code).Font(k.mono()).FontSize(13).TextColor(k.Ink).Width((w-6)/2).Padding(4, 0)
				}
			})
			accountAlert(c, k, sec.problem, w)
			ui.Row(c).Gap(8).Justify(ui.End).Width(w).Children(func() {
				acctBtn(c, k, lit("SecurityCard.tsx", "COPY"), "ghost", false, func() {
					c.WriteClipboardThen(strings.Join(sec.codes, "\n"), func(error) {})
				})
				acctBtn(c, k, lit("SecurityCard.tsx", "SAVE AS FILE"), "ghost", false, func() { s.saveCodesFile(sec, codesSaved) })
				acctBtn(c, k, lit("SecurityCard.tsx", "I SAVED THEM"), "primary", !settled, func() {
					codesSaved()
					sec.codes = nil
				})
			})
		})
		return
	}

	// .cr-acct-card: the card's caption is .cap (pixel, upper), its aside in mono.
	ui.Column(c).Width(w).Label("Security").Children(func() {
		if banner := mustChangeBanner(sec.factors); banner != "" {
			s.newPasswordView(c, k, w, sec)
		}
		ui.Row(c).Width(w).Gap(6).AlignItems(ui.Center).Margin(0, 0, 10, 0).Children(func() {
			ui.Text(c, k.caps("@"+username+" "+lit("SecurityCard.tsx", "is yours"))).Font(k.mono()).FontSize(11).FontWeight(700).LetterSpacing(k.track(.66)).TextColor(k.Ink)
			ui.Text(c, lit("SecurityCard.tsx", "protect it")).Font(k.mono()).FontSize(11).TextColor(k.Muted)
		})
		for _, row := range factorRows(sec.factors) {
			row := row
			s.secRow(c, k, w, "FACTOR", row.Label, row.State, false, func() {
				if row.Action == "add" {
					p1Btn(c, k, lit("FactorRows.tsx", "ADD"), "act", sec.busy, func() { s.addFactor(sec, row) }).Label("ADD " + row.Label)
					return
				}
				p1Btn(c, k, lit("FactorRows.tsx", "REMOVE"), "revoke", false, func() {
					sec.current, sec.problem, sec.removing = "", "", &row
				}).Label("REMOVE " + row.Label)
			})
		}
		if sec.elsewhere {
			note, url := passkeyElsewhere(registryOf(sec.factors))
			ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, note).Font(Sans).FontSize(12.5).TextColor(k.InkSoft).Wrap().Grow(1)
				p1Btn(c, k, lit("FactorRows.tsx", "OPEN"), "act", false, func() { go mygo.Shell.OpenExternal(url) })
			})
		}
		if sec.removing != nil {
			s.removeFactorRow(c, k, w, sec)
		}
		s.m17LinkedRows(c, k, w, closeIt)
		saved, label := rescueState(status.RecoveryCodesSavedAt, status.RecoveryCodesLeft)
		s.secRow(c, k, w, "RESCUE", lit("SecurityCard.tsx", "Save your recovery codes"), label, saved, func() {
			verb := lit("SecurityCard.tsx", "SHOW")
			if saved {
				verb = lit("SecurityCard.tsx", "SHOW NEW")
			}
			p1Btn(c, k, verb, "primary", false, func() { s.showCodes(sec) })
		})
		s.secRow(c, k, w, "LOCK", lockRowLabel(status.LockAfterMs), "", false, func() {
			labels := make([]string, len(lockChoices))
			for i, choice := range lockChoices {
				labels[i] = choice.label
			}
			selected := lockLabel(status.LockAfterMs)
			p1Select(c, k, "security-lock-after", lit("SecurityCard.tsx", "Lock after idle"), &selected, labels, func() {
				if i := slices.Index(labels, selected); i >= 0 {
					s.securityAct("setLock", []any{lockChoices[i].ms}, "LOCK", onProblem)
				}
			})
		})
		// Nothing could open it yet, so a button here would do nothing.
		if status.LockWaits == "" {
			s.secRow(c, k, w, "LOCK", lit("SecurityCard.tsx", "Lock this Mac now"), "", false, func() {
				p1Btn(c, k, lit("SecurityCard.tsx", "LOCK NOW"), "act", false, func() {
					closeIt()
					s.securityAct("lock", nil, "LOCK", onProblem)
				})
			})
		}
		if sec.trip && status.Passwordless {
			accountHint(c, k, cp("PROVIDER_COPY.WAITING"), "dim", w)
			acctBtn(c, k, lit("ProviderButtons.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser)
		}
		if sec.problem != "" {
			accountAlert(c, k, sec.problem, w)
		} else {
			accountAlert(c, k, *problem, w)
		}
		why := cp("ACCOUNT_COPY.LOCK_NOW_WHY")
		if status.UnlockBy == "passcode" {
			why = cp("PROVIDER_COPY.CHOSEN_PASSCODE_LOCK_WHY")
		}
		p1FootNote(c, k, why, w)
		p1FootNote(c, k, cp("ACCOUNT_COPY.SECURITY_WHY"), w)
	})
}

func registryOf(f *factorsView) string {
	if f == nil {
		return ""
	}
	return f.Registry
}

// secRow is FactorRows.tsx · Row: the kind, the label, the state (with the RESCUE tick), the action.
func (s *Store) secRow(c *ui.Context, k Ink, w float32, kind, label, state string, saved bool, action func()) {
	// .cr-acct-secrow: the kind in a 58 column, the label in body type, the
	// state in a box, the row's act bare at the right.
	if saved && state != "" {
		state = "✓ " + state
	}
	ui.Column(c).Width(w).Children(func() {
		// flex-wrap: wrap, 10 apart both ways: when the state and the act do not
		// fit beside the label they take a line of their own under it.
		ui.Box(c).Width(w).Padding(9, 0).Children(func() {
			ui.Row(c).Width(w).Gap(10).Wrap().AlignItems(ui.Center).Children(func() {
				ui.Text(c, kind).Font(k.mono()).FontSize(11).TextColor(k.Muted).MinWidth(58).NoWrap()
				ui.Text(c, label).Font(Sans).FontSize(13).TextColor(k.Ink).Grow(1).NoWrap()
				if state != "" {
					p1State(c, k, state, false)
				}
				action()
			})
		})
		ui.Box(c).Width(w).Height(1).Background(k.Hair2)
	})
}

// removeFactorRow is FactorRows.tsx · RemoveFactorRow: the password a removal costs.
func (s *Store) removeFactorRow(c *ui.Context, k Ink, w float32, sec *securityCard) {
	passwordless := s.account.status.Passwordless
	row := sec.removing
	prompt := removeFactorPrompt(row.Factor)
	ui.Column(c).Width(w).Gap(6).Padding(6, 0).Children(func() {
		accountLabel(c, k, prompt)
		ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
			if !passwordless {
				in := accountField(c, k, "factor-pass", prompt, "", &sec.current, true, false).Grow(1).AutoFocus()
				if in.Submitted() {
					s.removeFactor(sec)
				}
			}
			acctBtn(c, k, lit("FactorRows.tsx", "REMOVE IT"), "revoke", sec.busy || (!passwordless && sec.current == ""), func() { s.removeFactor(sec) })
			acctBtn(c, k, lit("FactorRows.tsx", "KEEP IT"), "ghost", false, func() { sec.current, sec.removing = "", nil })
		})
	})
}

func (s *Store) removeFactor(sec *securityCard) {
	status := s.account.status
	row := sec.removing
	if row == nil || (sec.current == "" && !status.Passwordless) || sec.busy {
		return
	}
	channel, args := "passkeyRemove", []any{row.ID, sec.current}
	if row.Factor == "totp" {
		channel, args = "totpRemove", []any{sec.current}
	}
	sec.busy, sec.problem, sec.trip = true, "", status.Passwordless
	s.accountCall(channel, args, func(data []byte, err error) {
		sec.busy, sec.trip = false, false
		r, err := readReply(data, err)
		switch {
		case err != nil:
			sec.problem = problemSentence("REMOVE_FACTOR", err)
		case !r.ok():
			sec.problem = refusalSentence(r.Reason, r.Message, status.Username)
		default:
			// The password leaves the card the moment it has been spent.
			sec.current, sec.removing = "", nil
			s.readFactors(sec)
		}
	})
}

// addFactor: the authenticator opens its sheet; a passkey goes to the page (this build has no Touch ID to give).
func (s *Store) addFactor(sec *securityCard, row factorRow) {
	if row.Factor == "totp" {
		s.openTotp(sec)
		return
	}
	if sec.busy {
		return
	}
	sec.busy, sec.problem, sec.trip = true, "", true
	s.accountCall("passkeyBrowser", nil, func(data []byte, err error) {
		sec.busy, sec.trip = false, false
		r, err := readReply(data, err)
		switch {
		case err != nil:
			sec.problem = lit("SecurityCard.tsx", "This Mac could not make a passkey. Try it in a browser instead.")
			sec.elsewhere = true
		case r.ok():
			sec.elsewhere = false
			s.readFactors(sec)
		case r.Reason == "unsupported":
			sec.elsewhere = true
		case r.Reason != "cancelled":
			sec.problem = refusalSentence(r.Reason, r.Message, s.account.status.Username)
		}
	})
}

func (s *Store) showCodes(sec *securityCard) {
	sec.problem, sec.trip = "", s.account.status.Passwordless
	s.accountCall("recoveryCodes", nil, func(data []byte, err error) {
		sec.trip = false
		r, err := readReply(data, err)
		switch {
		case err != nil:
			sec.problem = problemSentence("CODES", err)
		case r.ok():
			var codes []string
			if json.Unmarshal(r.Value, &codes) == nil && codes != nil {
				sec.codes, sec.codesAt = codes, time.Now()
			}
		default:
			sec.problem = refusalSentence(r.Reason, r.Message, s.account.status.Username)
		}
	})
}

// saveCodesFile is SAVE AS FILE: main owns the dialog and the codes; this only asks.
func (s *Store) saveCodesFile(sec *securityCard, codesSaved func()) {
	sec.problem = ""
	s.accountCall("saveRecoveryCodes", nil, func(data []byte, err error) {
		r, err := readReply(data, err)
		switch {
		case err != nil:
			sec.problem = problemSentence("SAVE_CODES", err)
		case r.ok():
			codesSaved()
			sec.codes = nil
		case r.Reason != "cancelled":
			sec.problem = lit("SecurityCard.tsx", "Could not write that file. Try another place.")
		}
	})
}
