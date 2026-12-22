package app

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// AccountSheet.tsx: SIGN IN / CREATE ACCOUNT, or the legacy password. The
// browser page is the way in until a registry says it has none.

var providerLabel = map[string]string{"github": "GitHub", "google": "Google"}

func (s *Store) accountSignInSheet(c *ui.Context, k Ink, w, h float32, closeIt func()) {
	p := s.account.sheet
	title := lit("AccountSheet.tsx", "Your Cookrew account")
	if p.state == "legacy" {
		title = lit("AccountSheet.tsx", "Set a password")
	}
	p1SheetFrame(c, k, w, h, 420, title, func() {
		p1HeadTitle(c, k, title)
	}, func(inner float32) {
		if !s.account.read {
			return
		}
		if p.naming != nil {
			s.handleCard(c, k, inner)
			return
		}
		if p.state != "legacy" && p.ladder == "" && p.onPage == "" {
			current := lit("AccountSheet.tsx", "SIGN IN")
			if p.state == "register" {
				current = lit("AccountSheet.tsx", "CREATE ACCOUNT")
			}
			p1Tabs(c, k, inner, current, []string{"SIGN IN", "CREATE ACCOUNT"}, p.busy, func(next string) {
				p.problem = ""
				p.state = "signin"
				if next == "CREATE ACCOUNT" {
					p.state = "register"
					s.checkUsername()
				}
			})
		}
		if p.ladder != "" {
			if p.climb == nil {
				accountText(c, k, p.ladder, inner)
				return
			}
			climb := p.climb
			s.ladderView(c, k, inner, climb, func(raw json.RawMessage) { s.landed(false, raw) }, func(sentence string) {
				// A ladder that went cold puts the password step back, with the reason.
				p.ladder, p.climb, p.problem = "", nil, sentence
				if climb.viaProvider {
					p.problem = cp("PROVIDER_COPY.LADDER_OVER")
				}
			})
			return
		}
		if p.onPage != "" {
			s.browserWait(c, k, inner)
			return
		}
		paged := p.page && p.state != "legacy"
		switch {
		case paged && p.state == "register":
			p1Hint(c, k, cp("BROWSER_COPY.CREATE_LEDE"), inner)
		case paged:
			p1Hint(c, k, cp("BROWSER_COPY.SIGN_IN_LEDE"), inner)
		case p.state == "signin":
			s.signInPane(c, k, inner)
		case p.state == "register":
			s.registerPane(c, k, inner)
		default:
			s.legacyPane(c, k, inner)
		}
		if p.state != "legacy" {
			s.providerButtons(c, k, inner, paged)
		}
		accountAlert(c, k, p.problem, inner)
		// .gs-sheet-foot: 18 above, the verbs at the right, 10 apart.
		ui.Row(c).Width(inner).Margin(18, 0, 0, 0).Gap(10).Justify(ui.End).AlignItems(ui.Center).Children(func() {
			p1Btn(c, k, lit("AccountSheet.tsx", "NOT NOW"), "ghost", false, closeIt)
			if paged {
				intent, label := "sign-in", cp("BROWSER_COPY.SIGN_IN")
				if p.state == "register" {
					intent, label = "create", cp("BROWSER_COPY.CREATE")
				}
				p1Btn(c, k, label, "primary", p.busy || p.waiting != "", func() { s.startPage(intent) })
				return
			}
			view := s.paneView()
			p1Btn(c, k, view.Primary, "primary", p.busy || p.waiting != "" || !view.CanGo, s.paneGo)
		})
		note := cp("ACCOUNT_COPY.NOT_NOW")
		if p.state == "legacy" {
			note = cp("ACCOUNT_COPY.LEGACY_KEEP_SERVING")
		}
		p1FootNote(c, k, note, inner)
		if p.state == "signin" {
			// A boxed ghost right under the note, as wide as its words.
			ui.Row(c).Children(func() {
				p1Btn(c, k, cp("ACCOUNT_COPY.ASK_HAVE_CODE"), "ghost", false, func() {
					s.account.sheet, s.account.asking = nil, true
				})
			})
		}
	}, closeIt)
}

func (s *Store) crossing() string {
	p := s.account.sheet
	if p.crossed[1] == normaliseUsername(p.username) {
		return p.crossed[0]
	}
	return ""
}

func (s *Store) paneView() paneView {
	p := s.account.sheet
	switch p.state {
	case "signin":
		return signInView(p.username, p.password, s.crossing())
	case "register":
		return registerView(p.username, p.check, p.password, p.confirm, s.crossing())
	}
	handle := ""
	if l := s.account.status.Legacy; l != nil {
		handle = l.Handle
	}
	return migrateView(p.password, p.confirm, handle)
}

// fieldRow is SheetPanes.tsx · FieldRow: the label, the input with its tag, the note.
func fieldRow(c *ui.Context, k Ink, label string, view fieldView, w float32, input func() ui.Element) ui.Element {
	accountLabel(c, k, label)
	return fieldRowNoLabel(c, k, view, w, input)
}

// fieldRowNoLabel is the same row without its .gs-label (the repeat field).
func fieldRowNoLabel(c *ui.Context, k Ink, view fieldView, w float32, input func() ui.Element) ui.Element {
	var el ui.Element
	ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
		el = input().Grow(1)
		// .cr-acct-tag: 62 across whether it says anything or not, so a verdict
		// appearing as the name is typed does not push the field around.
		ui.Box(c).MinWidth(62).AlignItems(ui.Center).Children(func() {
			if view.Tag != "" {
				// Drawn in capitals (text-transform), labelled as written.
				ui.Text(c, Caps(view.Tag)).Label(view.Tag).Font(Mono).FontSize(8.5).LetterSpacing(.51).TextColor(toneInk(k, view.Tone)).NoWrap()
			}
		})
	})
	if view.Note != "" {
		p1ToneHint(c, k, view.Note, view.Tone, w)
	}
	return el
}

// toneInk is .cr-acct-dim / -good / -bad.
func toneInk(k Ink, tone string) ui.Color {
	switch tone {
	case "good":
		return k.legible(routeOK)
	case "bad":
		return k.legible(routeRose)
	}
	return k.Muted
}

// p1ToneHint is a .gs-hint in one of the field's tones.
func p1ToneHint(c *ui.Context, k Ink, text, tone string, w float32) {
	ui.Box(c).Margin(5, 0, 0, 0).Width(w).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(11).LineHeight(1.27).TextColor(toneInk(k, tone)).Wrap().Width(w)
	})
}

// p1Lede is .cr-acct-lede: the sheet's opening sentence, 12.5/1.5 in ink-soft,
// 14 above and 12 under.
func p1Lede(c *ui.Context, k Ink, text string, w float32) {
	// 6 above: .cr-sheet .gs-consequence's own margin wins over the lede's 14.
	// None under it: its 12 collapses into the .gs-label's 16 below, and MyGo
	// adds margins instead of collapsing them.
	ui.Box(c).Margin(6, 0, 0, 0).Width(w).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(12.5).LineHeight(1.5).TextColor(k.InkSoft).Wrap().Width(w)
	})
}

func (s *Store) usernameRow(c *ui.Context, k Ink, view fieldView, w float32) {
	p := s.account.sheet
	in := fieldRow(c, k, lit("SheetPanes.tsx", "Username"), view, w, func() ui.Element {
		return accountField(c, k, "username", "Username", lit("SheetPanes.tsx", "@yourname"), &p.username, false, p.busy)
	})
	if in.Changed() && p.state == "register" {
		s.checkUsername()
	}
}

func (s *Store) signInPane(c *ui.Context, k Ink, w float32) {
	p := s.account.sheet
	view := s.paneView()
	p1Lede(c, k, view.Lede, w)
	s.usernameRow(c, k, view.Username, w)
	pass := fieldRow(c, k, lit("SheetPanes.tsx", "Password"), view.Password, w, func() ui.Element {
		return accountField(c, k, "password", "Password", "", &p.password, true, p.busy)
	})
	if pass.Submitted() {
		s.paneGo()
	}
}

func (s *Store) passwordPair(c *ui.Context, k Ink, view paneView, w float32) {
	p := s.account.sheet
	fieldRow(c, k, lit("SheetPanes.tsx", "Password"), view.Password, w, func() ui.Element {
		return accountField(c, k, "password", "Password", "", &p.password, true, p.busy)
	})
	// The repeat field has no label of its own: it is the password row again,
	// and the sheet says so once (SheetPanes.tsx's register pane).
	confirm := fieldRowNoLabel(c, k, view.Confirm, w, func() ui.Element {
		return accountField(c, k, "confirm", lit("SheetPanes.tsx", "Repeat the password"), "", &p.confirm, true, p.busy)
	})
	if confirm.Submitted() {
		s.paneGo()
	}
}

func (s *Store) registerPane(c *ui.Context, k Ink, w float32) {
	view := s.paneView()
	p1Lede(c, k, view.Lede, w)
	s.usernameRow(c, k, view.Username, w)
	s.passwordPair(c, k, view, w)
}

func (s *Store) legacyPane(c *ui.Context, k Ink, w float32) {
	view := s.paneView()
	handle := ""
	if l := s.account.status.Legacy; l != nil {
		handle = l.Handle
	}
	accountLabel(c, k, lit("SheetPanes.tsx", "Username"))
	ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, "@"+handle).Font(Mono).FontSize(12).TextColor(k.Ink).Grow(1)
		accountHint(c, k, lit("SheetPanes.tsx", "yours ✓"), "good", 80)
	})
	accountHint(c, k, view.Lede, "good", w)
	s.passwordPair(c, k, view, w)
}

// checkUsername is the create side's live check: HEAD once the typing stops.
func (s *Store) checkUsername() {
	p := s.account.sheet
	name := normaliseUsername(p.username)
	p.checkRev++
	if name == "" {
		p.check = "invalid"
		return
	}
	p.check = "checking"
	rev, typed := p.checkRev, p.username
	time.AfterFunc(checkDebounce, func() {
		s.update(func() {
			if s.account.sheet != p || p.checkRev != rev || p.state != "register" {
				return
			}
			s.accountCall("check", []any{name}, func(data []byte, err error) {
				if p.checkRev != rev || p.username != typed {
					return
				}
				p.check = "unknown"
				if err == nil {
					if answer := strings.Trim(string(data), `"`); answer != "" {
						p.check = answer
					}
				}
			})
		})
	})
}

// providerButtons is ProviderButtons.tsx.
func (s *Store) providerButtons(c *ui.Context, k Ink, w float32, paged bool) {
	p := s.account.sheet
	if len(p.providers) == 0 {
		return
	}
	if p.waiting != "" {
		accountText(c, k, waitingLabel(p.waiting), w)
		accountHint(c, k, cp("PROVIDER_COPY.WAITING"), "dim", w)
		acctBtn(c, k, lit("ProviderButtons.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser)
		return
	}
	// .cr-acct-providers: 12 under the lede, one full-width boxed ghost each, 8 apart.
	ui.Column(c).Width(w).Margin(12, 0, 0, 0).Gap(8).Children(func() {
		for _, offer := range p.providers {
			p1Btn(c, k, continueLabel(offer.Label), "ghost", p.busy, func() {
				if paged {
					s.startPage(offer.ID)
				} else {
					s.startProvider(offer.ID)
				}
			}).Width(w).Justify(ui.Center)
		}
	})
}
