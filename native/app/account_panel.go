package app

import (
	"encoding/base64"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// acctBtn is the sheet's buttons (grant-surface.css): gs-primary (amber),
// gs-ghost and gs-revoke, all pixel caps with a hard shadow.
func acctBtn(c *ui.Context, k Ink, label, tone string, disabled bool, do func()) ui.Element {
	bg, fg := k.Card, k.Ink
	switch tone {
	case "primary":
		bg, fg = k.Gold, k.OnGold
	case "revoke":
		fg = routeRose
	}
	b := ui.Box(c).Padding(5, 10).Background(bg).Border(2, k.Rule).Shadow(2, 2, 0, 0, k.Rule).Label(label).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(8.5).LetterSpacing(0.7).TextColor(fg).NoWrap()
	})
	if disabled {
		b.Opacity(0.45)
	} else {
		b.OnClick(do)
	}
	return b
}

func accountText(c *ui.Context, k Ink, message string, w float32) {
	ui.Text(c, message).Font(Sans).FontSize(13).LineHeight(1.45).TextColor(k.Ink).Wrap().Width(w)
}

// accountHint is .gs-hint, in a field note's tone.
func accountHint(c *ui.Context, k Ink, message, tone string, w float32) {
	color := k.Muted
	switch tone {
	case "good":
		color = routeOK
	case "bad":
		color = routeRose
	}
	ui.Text(c, message).Font(Sans).FontSize(11.5).LineHeight(1.4).TextColor(color).Wrap().Width(w)
}

func accountAlert(c *ui.Context, k Ink, message string, w float32) {
	if message != "" {
		ui.Text(c, message).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(routeRose).Wrap().Width(w)
	}
}

func accountField(c *ui.Context, k Ink, key, label, placeholder string, value *string, secret, disabled bool) ui.Element {
	// .cr-sheet .gs-input in the ink theme: paper, 1px rule, radius 8, 9/11 in at
	// 13px (a sheet's field is 36 tall with that padding and its line).
	field := ui.TextInputBase(c.Key("account-field-"+key), value).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).
		Height(36).Padding(0, 11).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(8).Disabled(disabled)
	if secret {
		field.Password()
	}
	return field
}

// accountLabel is .gs-label: 600 8px mono at .08em in the sheet's dim, 16 above
// and 5 under.
func accountLabel(c *ui.Context, k Ink, label string) {
	// No Label on the text: a field's own label is the input's, and a second
	// node reading "Username" is what a click by that word finds first.
	ui.Box(c).Height(10).Margin(16, 0, 5, 0).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(8).FontWeight(600).LetterSpacing(.64).TextColor(k.Muted).NoWrap()
	})
}

type accountAvatar struct {
	url   string
	image ui.ImageSource
}

// draw is .cr-acct-avatar: an amber circle with initials, a dashed "?" with nobody.
func (a *accountAvatar) draw(c *ui.Context, k Ink, face source.AccountFace, size float32) {
	if face.Avatar != a.url {
		a.url, a.image = face.Avatar, nil
		kind, body, _ := strings.Cut(a.url, ",")
		switch kind {
		case "data:image/png;base64", "data:image/jpeg;base64", "data:image/gif;base64", "data:image/webp;base64":
			if data, err := base64.StdEncoding.DecodeString(body); err == nil {
				a.image, _ = ui.DecodeImage(data)
			}
		}
	}
	bg, fg, initials := k.Gold, k.Ink, initialsOf(face.Username, face.DisplayName)
	if face.Username == "" {
		bg, fg, initials = ui.Transparent, k.Muted, "?"
	}
	ui.Box(c).Size(size, size).Radius(size/2).Clip().Background(bg).Border(2, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		if a.image != nil {
			ui.Image(c, a.image).Size(size, size).Fit(ui.Cover)
		} else {
			// 8.5px on the header's 24, 15px on the sheet's 44 (.cr-acct-big), 0.04em apart.
			fs := float32(8.5)
			if size >= 40 {
				fs = 15
			}
			ui.Text(c, initials).Font(Mono).FontSize(fs).LetterSpacing(fs * .04).TextColor(fg)
		}
	})
}

// accountAvatarButton is AccountAvatar: the one door, with the rose badge.
func (s *Store) accountAvatarButton(c *ui.Context, k Ink) {
	status := s.account.status
	face := status.AccountFace
	if s.account.face.Username != "" && s.account.face.Username == status.Username && !status.Locked {
		face = s.account.face
	}
	_, owner := s.src.(source.AccountOwner)
	requests := 0
	if owner {
		requests = status.Requests
	}
	b := ui.Box(c).Absolute().Right(54).Top(12).Size(24, 24).Label(avatarTitle(status.Username, requests)).Children(func() {
		s.account.avatar.draw(c, k, face, 24)
		if requests > 0 && !status.Locked {
			ui.Box(c).Absolute().Right(-8).Top(-6).Padding(1, 4).Radius(8).Background(k.Wait).Children(func() {
				ui.Text(c, itoa(requests)).Font(Mono).FontSize(8).TextColor(k.Card)
			})
		}
	})
	if owner {
		b.OnClick(s.openAccount)
	}
}

func (s *Store) accountToasts(c *ui.Context, k Ink, w float32) {
	a := &s.account
	for len(a.toasts) > 0 && time.Until(a.toasts[len(a.toasts)-1].expires) <= 0 {
		a.toasts = a.toasts[:len(a.toasts)-1]
	}
	if len(a.toasts) == 0 || a.status.Locked {
		return
	}
	c.After(time.Until(a.toasts[len(a.toasts)-1].expires))
	width := min(float32(350), w-32)
	ui.Column(c).Absolute().Right(16).Top(HeaderH + 10).Width(width).Gap(6).ZIndex(102).Children(func() {
		for _, toast := range a.toasts {
			ui.Box(c).Padding(10).Background(k.Card).Border(1, k.Rule).Children(func() {
				accountText(c, k, toast.Sentence, width-22)
			})
		}
	})
}

// accountSheetFrame is .gs-scrim + .gs-sheet: a titled card over the canvas.
func accountSheetFrame(c *ui.Context, k Ink, w, h, width float32, title string, head func(), body func(inner float32), closeIt func()) {
	pw := min(width, w-24)
	inner := pw - 34
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(113).Background(ui.RGB(45, 42, 32).Alpha(.32)).
		AlignItems(ui.Center).Justify(ui.Center).OnClick(closeIt).Children(func() {
		ui.Column(c).Width(pw).Background(k.Card).Border(2, k.Rule).Shadow(6, 6, 0, 0, k.Gold).OnClick(func() {}).Label(title).Children(func() {
			ui.Row(c).FillWidth().Padding(14, 15, 6, 15).AlignItems(ui.Center).Gap(10).Children(func() {
				head()
				ui.Spacer(c)
				ui.Text(c, "✕").Font(Sans).FontSize(16).TextColor(k.InkSoft).Padding(2, 6).Label(lit("ProfileSheet.tsx", "Close")).OnClick(closeIt)
			})
			ui.Scroll(c).Width(pw - 4).MaxHeight(max(80, h-110)).Children(func() {
				ui.Column(c).Width(pw-4).Padding(4, 15, 18, 15).Gap(9).Children(func() { body(inner) })
			})
		})
	})
}

// accountTabs is .cr-acct-tabs: ink and an amber underline on the open one, a rule under the row.
func accountTabs(c *ui.Context, k Ink, current string, options []string, locked bool, pick func(string)) {
	ui.Column(c).FillWidth().Margin(8, 0, 2, 0).Children(func() {
		ui.Row(c).FillWidth().Wrap().Children(func() {
			for _, label := range options {
				text, underline := k.Muted, ui.Transparent
				if current == label {
					text, underline = k.Ink, k.Gold
				}
				tab := ui.Column(c).Label(label).Children(func() {
					ui.Text(c, label).Height(24).Padding(6, 8, 0, 8).Font(Mono).FontSize(8.5).LetterSpacing(.5).TextColor(text).NoWrap()
					ui.Box(c).FillWidth().Height(3).Background(underline)
				})
				if !locked {
					tab.OnClick(func() { pick(label) })
				}
			}
		})
		ui.Box(c).FillWidth().Height(2).Background(k.Rule)
	})
}

func (s *Store) accountPanel(c *ui.Context, k Ink, w, h float32) {
	a := &s.account
	p, status := a.sheet, a.status
	closeIt := func() {
		if p.onPage != "" || p.waiting != "" || p.trip {
			s.cancelAccountBrowser()
		}
		a.sheet = nil
	}
	if (p.sec == nil || p.sec.totp == nil) && c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	switch {
	case !a.read || status.Username == "":
		s.accountSignInSheet(c, k, w, h, closeIt)
	default:
		s.profileSheet(c, k, w, h, closeIt)
	}
}

// profileSheet is ProfileSheet.tsx's frame: who, the tabs, and the state lines above them.
func (s *Store) profileSheet(c *ui.Context, k Ink, w, h float32, closeIt func()) {
	a := &s.account
	p, status := a.sheet, a.status
	p1SheetFrame(c, k, w, h, 560, "Profile @"+status.Username, func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
			a.sheetAvatar.draw(c, k, source.AccountFace{Username: status.Username, DisplayName: status.DisplayName}, 44)
			p1Title(c, k, "@"+strings.ToUpper(status.Username))
		})
	}, func(inner float32) {
		if status.Locked {
			accountText(c, k, cp("ACCOUNT_COPY.LOCKED_WHY"), inner)
			return
		}
		p1Tabs(c, k, inner, p.tab, profileTabs, false, func(next string) {
			if next == p.tab {
				return
			}
			*p = *s.newAccountSheet(next)
			s.loadAccountTab()
		})
		if m := status.RegistryMismatch; m != nil {
			accountAlert(c, k, registryMismatchSentence(m.SignedInAt, m.PointedAt), inner)
		}
		if status.SessionExpired && status.SignInAgainBecause != "" {
			accountAlert(c, k, signInAgainSentence(status.SignInAgainBecause), inner)
		}
		if status.SessionExpired {
			s.resumeSession(c, k, inner)
		}
		if !status.SessionExpired {
			accountAlert(c, k, p.problem, inner)
		}
		if p.trip && status.Passwordless {
			accountHint(c, k, cp("PROVIDER_COPY.WAITING"), "dim", inner)
			acctBtn(c, k, lit("ProfileSheet.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser)
		}
		// A mismatch is the end of the sheet's own reads; an ended session is not:
		// the resume card is above every tab, and the tabs still draw what they
		// last knew (ProfileSheet.tsx).
		if status.RegistryMismatch != nil {
			return
		}
		// An ended session draws the tab from what the status alone says (the
		// panes fall back to the handle); every other refused read waits.
		if !p.loaded && p.tab != tabWorkspaces && !status.SessionExpired {
			return
		}
		// .cr-acct-pane: 14 under the tabs. SECURITY is SecurityCard's own
		// .cr-acct-card instead, 6 under them (its margin over the tabs' 4).
		paneTop := float32(14)
		if status.SessionExpired {
			// The card's 4 under it collapses into the pane's 14 there; MyGo adds them.
			paneTop = 10
		}
		if p.tab == tabSecurity {
			paneTop = 6
		}
		ui.Column(c).Width(inner).Margin(paneTop, 0, 0, 0).Children(func() {
			switch p.tab {
			case tabProfile:
				s.accountProfileView(c, k, inner)
			case tabDevices:
				s.accountDevicesView(c, k, inner)
			case tabRequests:
				s.accountRequestsView(c, k, inner)
			case tabWorkspaces:
				s.accountWorkspacesView(c, k, inner)
			case tabSeats:
				s.accountSeatsView(c, k, inner)
			case tabSecurity:
				s.securityCardView(c, k, inner, s.securityFor(&p.sec), &p.secProblem, closeIt)
			}
		})
	}, closeIt)
}

// resumeSession is ResumeSession.tsx (account_resume.go).
func (s *Store) resumeSession(c *ui.Context, k Ink, w float32) {
	s.resumeView(c, k, w, &s.account.sheet.resume)
}

// browserWait is BrowserPane.tsx · BrowserWait.
func (s *Store) browserWait(c *ui.Context, k Ink, w float32) {
	// .cr-acct-providers: 12 under what is above, 8 apart — the sentence
	// (.gs-consequence), why (.gs-hint) and a full-width CANCEL.
	ui.Column(c).Width(w).Margin(12, 0, 0, 0).Gap(8).Children(func() {
		p1Consequence(c, k, cp("BROWSER_COPY.WAITING"), w)
		p1Hint(c, k, cp("BROWSER_COPY.WAITING_WHY"), w)
		p1Btn(c, k, lit("BrowserPane.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser).Width(w).Justify(ui.Center)
	})
}

// tpl fills a component's ${...} template, as written in its file.
func tpl(template string, pairs ...string) string {
	for i := 0; i+1 < len(pairs); i += 2 {
		template = strings.ReplaceAll(template, "${"+pairs[i]+"}", pairs[i+1])
	}
	return template
}
