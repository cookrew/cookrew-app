package app

import (
	"encoding/json"

	"github.com/egoist/mygo/ui"
)

// TotpSheet.tsx, NewPasswordCard.tsx and AccountPasswordCard.tsx.

type totpEnrolment struct {
	Secret  string   `json:"secret"`
	Otpauth string   `json:"otpauth"`
	QR      []string `json:"qr"`
}

type totpSheet struct {
	enrolment *totpEnrolment
	code      string
	busy      bool
	trip      bool
	problem   string
}

func (s *Store) openTotp(sec *securityCard) {
	t := &totpSheet{trip: s.account.status.Passwordless}
	sec.totp = t
	s.accountCall("totpEnrol", nil, func(data []byte, err error) {
		t.trip = false
		r, err := readReply(data, err)
		switch {
		case err != nil:
			t.problem = problemSentence("TOTP_ENROL", err)
		case r.ok():
			var e totpEnrolment
			if json.Unmarshal(r.Value, &e) == nil {
				t.enrolment = &e
			}
		default:
			t.problem = refusalSentence(r.Reason, r.Message, s.account.status.Username)
		}
	})
}

func (s *Store) confirmTotp(sec *securityCard) {
	t := sec.totp
	if t == nil || t.busy || !sixDigits.MatchString(t.code) {
		return
	}
	t.busy, t.problem = true, ""
	s.accountCall("totpConfirm", []any{t.code}, func(data []byte, err error) {
		t.busy = false
		r, err := readReply(data, err)
		switch {
		case err != nil:
			t.problem = problemSentence("TOTP_CONFIRM", err)
		case r.ok():
			// It is a factor only once the registry confirms a code.
			sec.totp = nil
			s.readFactors(sec)
		default:
			t.problem = refusalSentence(r.Reason, r.Message, s.account.status.Username)
		}
	})
}

// qrRows is the enrolment's QR as main drew it: rows of '0' and '1'.
func qrRows(rows []string) [][]bool {
	m := make([][]bool, len(rows))
	for i, row := range rows {
		m[i] = make([]bool, len(row))
		for j := range row {
			m[i][j] = row[j] == '1'
		}
	}
	return m
}

// totpSheetView is TotpSheet: the QR, the same secret as text, and a code back.
func (s *Store) totpSheetView(c *ui.Context, k Ink, w, h float32, sec *securityCard) {
	t := sec.totp
	closeIt := func() {
		if t.trip {
			s.cancelAccountBrowser()
		}
		sec.totp = nil
	}
	if c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	title := lit("TotpSheet.tsx", "Authenticator app")
	p1SheetFrame(c, k, w, h, 420, title, func() {
		p1HeadTitle(c, k, title)
	}, func(inner float32) {
		if t.trip && s.account.status.Passwordless {
			p1Hint(c, k, cp("PROVIDER_COPY.WAITING"), inner)
			p1Btn(c, k, lit("ProviderButtons.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser)
		}
		p1Sub(c, k, sc("APPROVAL_COPY.TOTP_HOW"))
		if e := t.enrolment; e != nil {
			if svg, err := ui.ParseSVG([]byte(qrSVG(qrRows(e.QR)))); err == nil && len(e.QR) > 0 {
				side := min(inner, float32(200))
				ui.Image(c, svg).Size(side, side).AlignSelf(ui.Center).Label(lit("TotpSheet.tsx", "Scan this with your authenticator app"))
			}
			// Shown, never logged — the same rule as the recovery codes.
			ui.Text(c, e.Secret).Font(Mono).FontSize(12).LetterSpacing(.8).TextColor(k.Ink).Wrap().Width(inner)
		}
		label := lit("TotpSheet.tsx", "Code from the app")
		accountLabel(c, k, label)
		before := t.code
		in := accountField(c, k, "totp", label, lit("TotpSheet.tsx", "000000"), &t.code, false, false).Width(inner).AutoFocus()
		if t.code != before {
			t.code = totpTyped(t.code)
		}
		if in.Submitted() {
			s.confirmTotp(sec)
		}
		p1Hint(c, k, sc("APPROVAL_COPY.TOTP_CODE_RULE"), inner)
		accountAlert(c, k, t.problem, inner)
		// .gs-sheet-foot: 18 above, the verbs at the right, 10 apart.
		ui.Row(c).Width(inner).Margin(18, 0, 0, 0).Gap(10).Justify(ui.End).AlignItems(ui.Center).Children(func() {
			p1Btn(c, k, lit("TotpSheet.tsx", "NOT NOW"), "ghost", false, closeIt)
			p1Btn(c, k, lit("TotpSheet.tsx", "CONFIRM"), "primary", t.busy || t.enrolment == nil || !sixDigits.MatchString(t.code), func() { s.confirmTotp(sec) })
		})
	}, closeIt)
}

// newPasswordCard is NewPasswordCard: "not me" ended every other session, and the owner finishes the job here.
type newPasswordCard struct {
	current, next string
	busy          bool
	problem       string
}

func (s *Store) newPasswordView(c *ui.Context, k Ink, w float32, sec *securityCard) {
	if sec.newPass == nil {
		sec.newPass = &newPasswordCard{}
	}
	n := sec.newPass
	strong := jsLen(n.next) >= minPassword
	ready := n.current != "" && strong && !n.busy
	submit := func() {
		if !ready {
			return
		}
		n.busy, n.problem = true, ""
		s.accountCall("setPassword", []any{map[string]string{"current": n.current, "next": n.next}}, func(data []byte, err error) {
			n.busy = false
			r, err := readReply(data, err)
			switch {
			case err != nil:
				n.problem = problemSentence("PASSWORD", err)
			case !r.ok():
				n.problem = refusalSentence(r.Reason, r.Message, s.account.status.Username)
			default:
				sec.newPass = nil
				s.readFactors(sec)
			}
		})
	}
	// .cr-acct-mustchange: the card's own box — cream, a 2px line, a 3/3 hard
	// shadow — 12/14 in, 14 under it (the security card below).
	// 12/14 in the CSS; 11/13 here, because MyGo's box puts the border's own
	// pixel inside the padding and the renderer's does not.
	ui.Box(c).Width(w).Margin(0, 0, 14, 0).Padding(11, 14, 13, 14).Background(k.Card).Border(2, k.Rule).Shadow(3, 3, 0, 0, k.Rule).
		Label(lit("NewPasswordCard.tsx", "Set a new password")).Children(func() {
		inner := w - 32
		// The caption is .cr-acct-cardhead: pixel 11, 700, .06em.
		ui.Text(c, Caps(sc("APPROVAL_COPY.MUST_CHANGE"))).Label(sc("APPROVAL_COPY.MUST_CHANGE")).Font(Mono).FontSize(11).FontWeight(700).LetterSpacing(.66).TextColor(k.Ink).Wrap().Width(inner)
		accountLabel(c, k, lit("NewPasswordCard.tsx", "Current password"))
		accountField(c, k, "must-current", lit("NewPasswordCard.tsx", "Current password"), "", &n.current, true, n.busy).Width(inner)
		accountLabel(c, k, lit("NewPasswordCard.tsx", "New password"))
		ui.Row(c).Width(inner).Gap(8).AlignItems(ui.Center).Children(func() {
			in := accountField(c, k, "must-next", lit("NewPasswordCard.tsx", "New password"), "", &n.next, true, n.busy).Grow(1)
			if in.Submitted() {
				submit()
			}
			// .cr-acct-tag: 62 across, the verdict in it once there is one.
			ui.Box(c).MinWidth(62).AlignItems(ui.Center).Children(func() {
				if n.next != "" {
					tone := routeRose
					if strong {
						tone = routeOK
					}
					ui.Text(c, Caps(passwordStrength(n.next))).Font(Mono).FontSize(8.5).LetterSpacing(.51).TextColor(tone).NoWrap()
				}
			})
		})
		if n.next != "" && !strong {
			p1ToneHint(c, k, cp("ACCOUNT_COPY.PASSWORD_WEAK"), "bad", inner)
		} else {
			p1Hint(c, k, cp("ACCOUNT_COPY.PASSWORD_RULE"), inner)
		}
		accountAlert(c, k, n.problem, inner)
		// .gs-sheet-foot: 18 above, the verb at the right.
		ui.Row(c).Width(inner).Margin(18, 0, 0, 0).Gap(10).Justify(ui.End).AlignItems(ui.Center).Children(func() {
			p1Btn(c, k, lit("NewPasswordCard.tsx", "SET A NEW PASSWORD"), "primary", !ready, submit)
		})
	})
}

// accountPasswordAsk is AccountPasswordCard: a provider-only account's first password on this machine.
type accountPasswordAsk struct {
	next, confirm string
	busy, trip    bool
	problem       string
}

func (s *Store) accountPasswordView(c *ui.Context, k Ink, w, h float32) {
	a := &s.account
	if a.askPassword == nil {
		a.askPassword = &accountPasswordAsk{}
	}
	ap := a.askPassword
	canGo, note := firstPasswordView(ap.next, ap.confirm)
	later := func() {
		if ap.trip {
			s.cancelAccountBrowser()
		}
		a.passwordLater, a.askPassword = true, nil
	}
	save := func() {
		if ap.busy || !canGo {
			return
		}
		ap.busy, ap.trip, ap.problem = true, true, ""
		s.accountCall("setPassword", []any{map[string]string{"current": "", "next": ap.next}}, func(data []byte, err error) {
			ap.busy, ap.trip = false, false
			r, err := readReply(data, err)
			switch {
			case err != nil:
				ap.problem = lit("AccountPasswordCard.tsx", "The password could not be set. Try again.")
			case !r.ok():
				ap.problem = providerRefusal(r.Reason, r.Message)
			default:
				a.askPassword = nil
				s.refreshAccount()
			}
		})
	}
	title := cp("PROVIDER_COPY.ACCOUNT_PASSWORD_TITLE")
	p1SheetFrameHead(c, k, w, h, 420, 25, title, func() {
		p1HeadTitle(c, k, title)
	}, func(inner float32) {
		p1Hint(c, k, cp("PROVIDER_COPY.ACCOUNT_PASSWORD_WHY"), inner)
		p1Hint(c, k, lit("AccountPasswordCard.tsx", "Signed in as @")+a.status.Username+".", inner)
		// .cr-acct-providers: the two fields at the sheet's width, 8 apart.
		ui.Column(c).Width(inner).Margin(12, 0, 0, 0).Gap(8).Children(func() {
			accountField(c, k, "first-next", lit("AccountPasswordCard.tsx", "New account password"), lit("AccountPasswordCard.tsx", "new account password"), &ap.next, true, ap.busy).Width(inner).AutoFocus()
			in := accountField(c, k, "first-confirm", lit("AccountPasswordCard.tsx", "New account password again"), lit("AccountPasswordCard.tsx", "new account password again"), &ap.confirm, true, ap.busy).Width(inner)
			if in.Submitted() {
				save()
			}
		})
		if ap.next != "" && note != "" {
			p1Hint(c, k, note, inner)
		}
		accountAlert(c, k, ap.problem, inner)
		if ap.trip {
			p1Hint(c, k, cp("PROVIDER_COPY.WAITING"), inner)
			p1Btn(c, k, lit("ProviderButtons.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser)
		}
		// .gs-sheet-foot: 18 above, the verbs at the right, 10 apart.
		ui.Row(c).Width(inner).Margin(18, 0, 0, 0).Gap(10).Justify(ui.End).AlignItems(ui.Center).Children(func() {
			p1Btn(c, k, lit("AccountPasswordCard.tsx", "LATER"), "ghost", false, later)
			p1Btn(c, k, lit("AccountPasswordCard.tsx", "SET PASSWORD"), "primary", ap.busy || !canGo, save)
		})
		p1FootNote(c, k, cp("PROVIDER_COPY.ACCOUNT_PASSWORD_LATER"), inner)
	}, nil)
}
