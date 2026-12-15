package app

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// The acts of AccountSheet.tsx, then HandleCard.tsx, FirstRunCard.tsx (the
// join half) and JoinCard.tsx.

func continueLabel(label string) string { return "CONTINUE WITH " + strings.ToUpper(label) }
func waitingLabel(id string) string     { return "Waiting for " + providerLabel[id] + "…" }

// landed: a sign-in closes the sheet; a new account or password goes on to the security sheet (D3, shown once).
//
// The act answers with the status it left (AccountSheet.tsx · onDone(result.value)),
// and that is the status, as AccountSurface's setStatus makes it; only an
// answer that carries none sends the surface back to read it.
func (s *Store) landed(created bool, value json.RawMessage) {
	s.account.sheet = nil
	if created {
		s.account.security, s.account.securityProblem, s.account.securityResume = &securityCard{}, "", nil
	}
	var next source.AccountStatus
	if value != nil && json.Unmarshal(value, &next) == nil && next.Username != "" {
		s.takeStatus(value)
		return
	}
	s.account.read = false
	s.refreshAccount()
}

func (s *Store) land(l landing) {
	p := s.account.sheet
	switch l.Kind {
	case "stay":
		p.problem = l.Sentence
	case "ladder":
		p.ladder = l.Sentence
	default:
		p.problem = ""
		p.crossed = [2]string{l.Sentence, normaliseUsername(p.username)}
		p.password, p.confirm = "", ""
		p.state = l.To
		if l.To == "register" {
			s.checkUsername()
		}
	}
}

func (s *Store) paneGo() {
	p := s.account.sheet
	view := s.paneView()
	name := normaliseUsername(p.username)
	if p.busy || p.waiting != "" || !view.CanGo {
		return
	}
	if view.CrossesToSignIn {
		s.land(crossingFor("register", name, "taken", "", "", 0))
		return
	}
	channel, input, doing := "signIn", map[string]string{"username": name, "password": p.password}, "SIGN_IN"
	switch p.state {
	case "register":
		channel, doing = "claim", "CLAIM"
	case "legacy":
		channel, input, doing = "migrate", map[string]string{"password": p.password}, "CLAIM"
	}
	p.busy, p.problem = true, ""
	state := p.state
	s.accountCall(channel, []any{input}, func(data []byte, err error) {
		p.busy = false
		if state == "signin" {
			p.password = ""
		}
		r, err := readReply(data, err)
		switch {
		case err != nil:
			p.problem = problemSentence(doing, err)
		case r.ok():
			s.landed(state != "signin", r.Value)
		case state == "signin" && r.Reason != "second_factor" && (r.Reason == "bad_credentials" || r.Reason == "session-expired"):
			// A refused password is the one moment the sign-in side asks HEAD.
			count := 0
			if p.tries[0] == name {
				count, _ = p.tries[1].(int)
			}
			count++
			p.tries = [2]any{name, count}
			s.accountCall("check", []any{name}, func(data []byte, err error) {
				check := ""
				if err == nil {
					check = strings.Trim(string(data), `"`)
				}
				s.land(crossingFor("signin", name, r.Reason, r.Message, check, count))
			})
		case state == "legacy":
			handle := ""
			if l := s.account.status.Legacy; l != nil {
				handle = l.Handle
			}
			s.land(crossingFor("register", handle, r.Reason, r.Message, "", 0))
		default:
			s.land(crossingFor(state, name, r.Reason, r.Message, "", 0))
			if r.Reason == "second_factor" {
				p.climb = newLadder(r.Step, p.ladder, false)
			}
		}
	})
}

// startProvider is the provider's own trip (oauthStart).
func (s *Store) startProvider(id string) {
	p := s.account.sheet
	if p.busy || p.waiting != "" {
		return
	}
	p.waiting, p.problem = id, ""
	s.accountCall("oauthStart", []any{id}, func(data []byte, err error) {
		p.waiting = ""
		r, err := readReply(data, err)
		switch {
		case err != nil:
			p.problem = problemSentence("SIGN_IN", err)
		case r.ok():
			s.landed(false, r.Value)
		case r.Reason == "new_identity":
			p.naming = &accountNaming{Provider: r.Provider, Suggest: r.Suggest, Free: r.Free, Email: r.Email, value: r.Suggest}
			p.naming.check = initialHandleCheck(p.naming)
		case r.Reason == "second_factor":
			lede := r.Message
			if lede == "" {
				lede = cp("ACCOUNT_COPY.SESSION_SECOND_FACTOR")
			}
			p.ladder = lede
			p.climb = newLadder(r.Step, lede, true)
		default:
			p.problem = providerRefusal(r.Reason, r.Message)
		}
	})
}

// startPage is the trip to the page (browser-auth-store.ts · runPageTrip).
func (s *Store) startPage(intent string) {
	p := s.account.sheet
	if p.busy || p.waiting != "" || p.onPage != "" {
		return
	}
	p.onPage, p.problem = intent, ""
	s.accountCall("browserSignIn", []any{intent}, func(data []byte, err error) {
		p.onPage = ""
		r, err := readReply(data, err)
		switch {
		case err != nil:
			p.problem = problemSentence("SIGN_IN", err)
		case r.ok():
			s.landed(intent == "create", r.Value)
		case r.Reason == "unsupported":
			s.account.pageMissing, p.page = true, false
			if intent == "github" || intent == "google" {
				s.startProvider(intent)
			}
		default:
			p.problem = providerRefusal(r.Reason, r.Message)
		}
	})
}

func initialHandleCheck(n *accountNaming) string {
	switch {
	case n.Free:
		return "free"
	case n.Suggest == "":
		return "invalid"
	}
	return "taken"
}

// handleCard is HandleCard.tsx: choose a name for a provider identity, checked as it is typed.
func (s *Store) handleCard(c *ui.Context, k Ink, w float32) {
	p := s.account.sheet
	n := p.naming
	name := normaliseUsername(n.value)
	canGo, note, tone := handleView(name, n.check)
	// .cr-acct-cardhead: pixel 11, 700, .06em, upper; 10 under it.
	ui.Box(c).Width(w).Margin(0, 0, 10, 0).Children(func() {
		ui.Text(c, k.caps(cp("PROVIDER_COPY.HANDLE_TITLE"))).Label(cp("PROVIDER_COPY.HANDLE_TITLE")).Font(k.mono()).FontSize(11).FontWeight(700).LetterSpacing(k.track(.66)).TextColor(k.Ink).Wrap().Width(w)
	})
	who := lit("HandleCard.tsx", "Signed in with") + " " + providerLabel[n.Provider] + "."
	if n.Email != nil {
		who = lit("HandleCard.tsx", "Signed in with") + " " + providerLabel[n.Provider] + " as " + *n.Email + "."
	}
	ui.Box(c).Width(w).Children(func() {
		ui.Text(c, who+" "+cp("PROVIDER_COPY.HANDLE_WHY")).Font(Sans).FontSize(11).LineHeight(1.27).TextColor(k.Muted).Wrap().Width(w)
	})
	accountLabel(c, k, lit("HandleCard.tsx", "Username"))
	in := accountField(c, k, "handle", "Username", "", &n.value, false, n.busy).Width(w)
	// .cr-sheet .gs-hint wears the sheet's muted whatever its tone (the ink
	// theme's rule outranks .cr-acct-bad), so the verdict reads in the hint's ink.
	_ = tone
	p1Hint(c, k, note, w)
	accountAlert(c, k, n.problem, w)
	claim := func() {
		if n.busy || !canGo {
			return
		}
		n.busy, n.problem = true, ""
		s.accountCall("oauthClaim", []any{name}, func(data []byte, err error) {
			n.busy = false
			r, err := readReply(data, err)
			switch {
			case err != nil:
				n.problem = lit("HandleCard.tsx", "That did not go through. Try again.")
			case r.ok():
				s.landed(true, r.Value)
			case r.Reason == "taken":
				n.check = "taken"
			default:
				n.problem = providerRefusal(r.Reason, r.Message)
			}
		})
	}
	if in.Changed() {
		s.checkHandle(n)
	}
	if in.Submitted() {
		claim()
	}
	// .gs-sheet-foot: 18 above, the verbs at the right, 10 apart.
	ui.Row(c).Width(w).Margin(18, 0, 0, 0).Gap(10).Justify(ui.End).AlignItems(ui.Center).Children(func() {
		p1Btn(c, k, lit("HandleCard.tsx", "BACK"), "ghost", n.busy, func() { p.naming = nil })
		p1Btn(c, k, lit("HandleCard.tsx", "CREATE ACCOUNT"), "primary", n.busy || !canGo, claim)
	})
	p1FootNote(c, k, cp("PROVIDER_COPY.ALREADY_HAVE"), w)
}

func (s *Store) checkHandle(n *accountNaming) {
	name := normaliseUsername(n.value)
	n.checkRev++
	if name == n.Suggest {
		n.check = initialHandleCheck(n)
		return
	}
	if usernameProblem(name) != "ok" {
		n.check = "invalid"
		return
	}
	n.check = "checking"
	rev := n.checkRev
	time.AfterFunc(checkDebounce, func() {
		s.update(func() {
			if n.checkRev != rev {
				return
			}
			s.accountCall("check", []any{name}, func(data []byte, err error) {
				if n.checkRev != rev {
					return
				}
				n.check = "unknown"
				if err == nil {
					if answer := strings.Trim(string(data), `"`); answer != "" {
						n.check = answer
					}
				}
			})
		})
	})
}

// accountCards draws what is over the canvas without a scrim: the first-run
// card's join half, and the JoinCard that spends a code.
func (s *Store) accountCards(c *ui.Context, k Ink, w float32) {
	a := &s.account
	if a.status.Username != "" || (!a.asking && a.join == nil) {
		steadyGap(c)
		return
	}
	// .cr-acct-firstrun: a .gs-sheet.gs-small on the canvas itself, 72 down and
	// 24 in, no scrim — the paper card that lifts, 22/24 in.
	cw := min(float32(420), w-48)
	ui.Column(c).Absolute().Left(24).Top(72).Width(cw).Padding(22, 24).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).
		Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))).ZIndex(108).Children(func() {
		if a.join != nil {
			s.joinCard(c, k, cw-50)
			return
		}
		s.firstRunJoin(c, k, cw-50)
	})
}

func (s *Store) firstRunJoin(c *ui.Context, k Ink, w float32) {
	a := &s.account
	title := cp("ACCOUNT_COPY.ASK_JOIN_TITLE")
	p1CardHead(c, k, w, title, lit("FirstRunCard.tsx", "Close"), func() { a.asking = false })
	p1Consequence(c, k, cp("ACCOUNT_COPY.ASK_JOIN_LEDE"), w)
	accountLabel(c, k, cp("ACCOUNT_COPY.FIRST_RUN_JOIN_ASK"))
	code := normaliseJoinCode(a.joinTyped)
	offer := func() {
		if code != "" {
			a.join, a.joinTyped = &joinCard{code: code}, ""
		}
	}
	// .cr-acct-row: the field and JOIN, 10 apart, the button centred on it.
	ui.Row(c).Width(w).Gap(10).AlignItems(ui.Center).Children(func() {
		in := accountField(c, k, "join-code", cp("ACCOUNT_COPY.JOIN_FIELD_LABEL"), "7KQ4-M2XB", &a.joinTyped, false, false).Grow(1)
		if in.Submitted() {
			offer()
		}
		p1Btn(c, k, cp("ACCOUNT_COPY.JOIN_GO"), "primary", code == "", offer)
	})
	p1Hint(c, k, cp("ACCOUNT_COPY.FIRST_RUN_JOIN_HOW"), w)
	// .gs-sheet-foot.cr-acct-firstrun-foot: wrapped, at the right, 10 apart both ways.
	ui.Row(c).Width(w).Margin(18, 0, 0, 0).Gap(10).Wrap().Justify(ui.End).Children(func() {
		open := func(state string) {
			a.asking = false
			s.openAccount()
			s.account.sheet.state = state
		}
		p1Btn(c, k, lit("account-store.ts", "SIGN IN WITH PASSWORD"), "primary", false, func() { open("signin") })
		p1Btn(c, k, lit("account-store.ts", "CREATE AN ACCOUNT"), "primary", false, func() { open("register") })
		p1Btn(c, k, lit("account-store.ts", "NOT NOW"), "ghost", false, func() { a.asking = false })
	})
}

// joinCard is JoinCard.tsx: the code shown, not editable, and one press that spends it.
func (s *Store) joinCard(c *ui.Context, k Ink, w float32) {
	a := &s.account
	j := a.join
	title := cp("ACCOUNT_COPY.JOIN_TITLE")
	p1CardHead(c, k, w, title, lit("JoinCard.tsx", "Close"), func() { a.join = nil })
	p1Consequence(c, k, cp("ACCOUNT_COPY.JOIN_LEDE"), w)
	// .cr-acct-joincode: pixel 22 at .22em, centred, 10 under the lede.
	ui.Box(c).Width(w).Height(29).Margin(10, 0, 0, 0).Padding(0, 0, 2, 0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, j.code).Font(k.mono()).FontSize(22).LetterSpacing(k.track(4.84)).TextColor(k.Ink).NoWrap()
	})
	// .gs-sheet-foot: 18 above, the verbs at the right, 10 apart.
	ui.Row(c).Width(w).Margin(18, 0, 0, 0).Gap(10).Justify(ui.End).AlignItems(ui.Center).Children(func() {
		p1Btn(c, k, lit("JoinCard.tsx", "NOT NOW"), "ghost", j.busy, func() { a.join = nil })
		p1Btn(c, k, cp("ACCOUNT_COPY.JOIN_GO"), "primary", j.busy, func() {
			j.busy, j.problem = true, ""
			s.accountCall("join", []any{map[string]string{"code": j.code}}, func(data []byte, err error) {
				j.busy = false
				r, err := readReply(data, err)
				switch {
				case err != nil:
					j.problem = problemSentence("JOIN", err)
				case r.ok():
					a.join = nil
					s.refreshAccount()
				default:
					j.problem = joinRefusalSentence(r.Reason, r.Message)
				}
			})
		})
	})
	if j.problem != "" {
		accountAlert(c, k, j.problem, w)
	} else {
		p1FootNote(c, k, cp("ACCOUNT_COPY.JOIN_ONCE"), w)
	}
}
