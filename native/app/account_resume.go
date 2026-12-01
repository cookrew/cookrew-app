package app

import (
	"encoding/json"

	"github.com/egoist/mygo/ui"
)

// ResumeSession.tsx and ResumeLadder.tsx: the session ended — the sentence,
// the field, and the whole way back, with the rungs in the same card when
// cookrew.dev asks for one more step.

// secondFactorStep is account-v2.ts · SecondFactorStep.
type secondFactorStep struct {
	Pending   string   `json:"pending"`
	Next      []string `json:"next"`
	ExpiresAt int64    `json:"expiresAt"`
}

type resumeState struct {
	page, onPage bool
	password     string
	busy         bool
	problem      string
	waiting      string
	providers    []accountProvider
	asked        bool
	climb        *ladderCard
}

// ladderCard is ResumeLadder's state. The password is not here: main holds it for the length of the ladder.
type ladderCard struct {
	step              secondFactorStep
	lede, rung, code  string
	busy, asked       bool
	said              string
	viaProvider, gone bool
}

func newLadder(step *secondFactorStep, lede string, viaProvider bool) *ladderCard {
	if step == nil {
		return nil
	}
	return &ladderCard{step: *step, lede: lede, rung: firstRung(step.Next), viaProvider: viaProvider}
}

func (s *Store) resumeView(c *ui.Context, k Ink, w float32, rp **resumeState) {
	a := &s.account
	if *rp == nil {
		*rp = &resumeState{page: !a.pageMissing}
	}
	r := *rp
	passwordless := a.status.Passwordless
	if !r.asked {
		r.asked = true
		s.accountCall("oauthProviders", nil, func(data []byte, err error) {
			if err == nil {
				json.Unmarshal(data, &r.providers)
			}
		})
	}
	resumed := func(raw json.RawMessage) {
		*rp = nil
		s.takeStatus(raw)
		s.refreshAccount()
	}
	if r.page {
		accountText(c, k, cp("BROWSER_COPY.SESSION_ENDED"), w)
		if r.onPage {
			s.browserWait(c, k, w)
		} else {
			acctBtn(c, k, cp("BROWSER_COPY.RESUME"), "primary", r.busy, func() {
				r.onPage, r.problem = true, ""
				s.accountCall("browserResume", nil, func(data []byte, err error) {
					r.onPage = false
					reply, err := readReply(data, err)
					switch {
					case err != nil:
						r.problem = problemSentence("SIGN_IN", err)
					case reply.ok():
						resumed(reply.Value)
					case reply.Reason == "unsupported":
						a.pageMissing, r.page = true, false
					default:
						r.problem = providerRefusal(reply.Reason, reply.Message)
					}
				})
			})
		}
		accountAlert(c, k, r.problem, w)
		return
	}
	if passwordless {
		accountText(c, k, cp("PROVIDER_COPY.SESSION_ENDED"), w)
	} else {
		accountText(c, k, cp("ACCOUNT_COPY.SESSION_ENDED"), w)
	}
	if r.climb != nil {
		s.ladderView(c, k, w, r.climb, func(raw json.RawMessage) { resumed(raw) }, func(sentence string) {
			r.climb = nil
			r.problem = sentence
			if passwordless {
				r.problem = cp("PROVIDER_COPY.LADDER_OVER")
			}
		})
		return
	}
	resume := func() {
		if r.busy || r.password == "" {
			return
		}
		r.busy, r.problem = true, ""
		s.accountCall("resume", []any{r.password}, func(data []byte, err error) {
			// The password is dropped either way: from here the ladder is addressed by its pending id.
			r.busy, r.password = false, ""
			reply, err := readReply(data, err)
			switch {
			case err != nil:
				r.problem = problemSentence("RESUME", err)
			case reply.ok():
				resumed(reply.Value)
			case reply.Reason == "second_factor":
				r.climb = newLadder(reply.Step, orSecondFactor(reply.Message), false)
			default:
				r.problem = refusedSentence("RESUME", reply.Reason, reply.Message, "")
			}
		})
	}
	if !passwordless {
		ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
			in := accountField(c, k, "resume", lit("ResumeSession.tsx", "Password"), lit("ResumeSession.tsx", "password"), &r.password, true, r.busy).Grow(1)
			if in.Submitted() {
				resume()
			}
			acctBtn(c, k, lit("ResumeSession.tsx", "CARRY ON"), "primary", r.busy || r.password == "", resume)
		})
	}
	if r.waiting != "" {
		accountText(c, k, waitingLabel(r.waiting), w)
		accountHint(c, k, cp("PROVIDER_COPY.WAITING"), "dim", w)
		acctBtn(c, k, lit("ProviderButtons.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser)
	} else if len(r.providers) > 0 {
		ui.Row(c).Width(w).Gap(8).Wrap().Children(func() {
			for _, offer := range r.providers {
				acctBtn(c, k, continueLabel(offer.Label), "ghost", r.busy, func() { s.resumeWith(r, offer.ID) })
			}
		})
	}
	accountAlert(c, k, r.problem, w)
}

func orSecondFactor(message string) string {
	if message != "" {
		return message
	}
	return cp("ACCOUNT_COPY.SESSION_SECOND_FACTOR")
}

// resumeWith is the same device back through the provider, and the same ladder.
func (s *Store) resumeWith(r *resumeState, provider string) {
	if r.busy || r.waiting != "" {
		return
	}
	r.waiting, r.problem = provider, ""
	s.accountCall("oauthStart", []any{provider}, func(data []byte, err error) {
		r.waiting = ""
		reply, err := readReply(data, err)
		switch {
		case err != nil:
			r.problem = problemSentence("RESUME", err)
		case reply.ok():
			s.takeStatus(reply.Value)
			s.refreshAccount()
		case reply.Reason == "second_factor":
			r.climb = newLadder(reply.Step, orSecondFactor(reply.Message), true)
		case reply.Reason != "new_identity":
			r.problem = providerRefusal(reply.Reason, reply.Message)
		}
	})
}

// ladderView is ResumeLadder: the commonest rung open, the other ways one button each.
func (s *Store) ladderView(c *ui.Context, k Ink, w float32, l *ladderCard, signedIn func(json.RawMessage), over func(string)) {
	settle := func(data []byte, err error) {
		if l.gone {
			return
		}
		l.busy = false
		reply, err := readReply(data, err)
		if err != nil {
			l.said = problemSentence("RESUME", err)
			return
		}
		if reply.ok() && reply.Value != nil {
			l.gone = true
			signedIn(reply.Value)
			return
		}
		reason := reply.Reason
		if reason == "" {
			reason = "unknown"
		}
		sentence := refusedSentence("RESUME", reason, reply.Message, "")
		// A wrong code leaves the field open; a pending that is gone sends the owner back to the password.
		if ladderIsOver(reason) {
			l.gone = true
			over(sentence)
		} else {
			l.said = sentence
		}
	}
	verify := func() {
		if l.busy || jsTrim(l.code) == "" || l.rung == "approve" {
			return
		}
		l.busy, l.said = true, ""
		input := map[string]string{"pending": l.step.Pending, "factor": l.rung, "code": jsTrim(l.code)}
		s.accountCall("resumeCode", []any{input}, func(data []byte, err error) {
			if !l.gone {
				l.code = ""
			}
			settle(data, err)
		})
	}
	ask := func() {
		if l.busy {
			return
		}
		l.busy, l.said = true, ""
		s.accountCall("resumeAsk", []any{l.step.Pending}, func(data []byte, err error) {
			if l.gone {
				return
			}
			reply, rerr := readReply(data, err)
			if rerr != nil || !reply.ok() {
				settle(data, err)
				return
			}
			l.busy, l.rung, l.asked = false, "approve", true
			// Nothing is pushed to the phone, so the sentence names where to look.
			l.said = cp("ACCOUNT_COPY.LADDER_ASKED_HONEST")
			s.accountCall("resumeWait", []any{l.step.Pending}, settle)
		})
	}
	other := otherRung(l.rung, l.step.Next)
	ui.Column(c).Width(w).Gap(8).Children(func() {
		accountText(c, k, l.lede, w)
		if l.rung != "approve" {
			label, hint, placeholder := cp("ACCOUNT_COPY.LADDER_TOTP_LABEL"), cp("ACCOUNT_COPY.LADDER_TOTP_HINT"), lit("ResumeLadder.tsx", "123456")
			if l.rung == "recovery" {
				label, hint, placeholder = cp("ACCOUNT_COPY.LADDER_RECOVERY_LABEL"), cp("ACCOUNT_COPY.LADDER_RECOVERY_HINT"), lit("ResumeLadder.tsx", "ABCD-EFGH")
			}
			accountLabel(c, k, label)
			ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
				in := accountField(c, k, "ladder-"+l.rung, label, placeholder, &l.code, false, false).Grow(1).AutoFocus()
				if in.Submitted() {
					verify()
				}
				acctBtn(c, k, lit("ResumeLadder.tsx", "VERIFY"), "primary", l.busy || jsTrim(l.code) == "", verify)
			})
			accountHint(c, k, hint, "dim", w)
		}
		ui.Row(c).Width(w).Gap(8).Wrap().Children(func() {
			if other != "" {
				verb := lit("ResumeLadder.tsx", "Use the authenticator")
				if other == "recovery" {
					verb = lit("ResumeLadder.tsx", "Use a recovery code")
				}
				acctBtn(c, k, verb, "ghost", l.busy, func() { l.code, l.said, l.rung = "", "", other })
			}
			if hasFactor(l.step.Next, "approve") && !l.asked {
				acctBtn(c, k, cp("ACCOUNT_COPY.LADDER_ASK"), "ghost", l.busy, ask)
			}
		})
		accountAlert(c, k, l.said, w)
	})
}
