package app

import (
	"encoding/base64"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func accountInitials(face source.AccountFace) string {
	if face.Initials != "" {
		return face.Initials
	}
	name := face.DisplayName
	if strings.TrimSpace(name) == "" {
		name = face.Username
	}
	words := strings.Fields(strings.NewReplacer("-", " ", "_", " ").Replace(name))
	switch len(words) {
	case 0:
		return "?"
	case 1:
		r := []rune(words[0])
		return strings.ToUpper(string(r[:min(len(r), 2)]))
	default:
		return strings.ToUpper(string([]rune{[]rune(words[0])[0], []rune(words[1])[0]}))
	}
}

type accountAvatar struct {
	url   string
	image ui.ImageSource
}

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
	background := k.Paper2
	if face.Username != "" {
		background = k.Gold
	}
	ui.Box(c).Size(size, size).Radius(size/2).Clip().Background(background).Border(2, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		if a.image != nil {
			ui.Image(c, a.image).Size(size, size).Fit(ui.Cover)
		} else {
			ui.Text(c, accountInitials(face)).Font(Mono).FontSize(size * .38).TextColor(k.Ink)
		}
	})
}

func (s *Store) accountAvatarButton(c *ui.Context, k Ink) {
	status := s.account.status
	ui.Box(c).Absolute().Right(54).Top(10).Size(28, 28).Label("Account profile").OnClick(s.openAccount).Children(func() {
		face := status.AccountFace
		if s.account.face.Username != "" && s.account.face.Username == status.Username && !status.Locked {
			face = s.account.face
		}
		s.account.avatar.draw(c, k, face, 28)
		if status.Requests > 0 && !status.Locked {
			ui.Box(c).Absolute().Right(-5).Top(-4).Padding(1, 4).Radius(8).Background(k.Wait).Label("Account requests").OnClick(func() { s.openAccountTab(accountRequests) }).Children(func() {
				ui.Text(c, fmt.Sprint(status.Requests)).Font(Mono).FontSize(8).TextColor(k.Card)
			})
		}
	})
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

func (s *Store) accountPanel(c *ui.Context, k Ink, w, h float32) {
	a := &s.account
	p, status := a.sheet, a.status
	_, owner := s.src.(source.AccountOwner)
	closeIt := func() {
		if !p.busy {
			a.sheet = nil
		}
	}
	if c.Shortcut(0, ui.KeyEscape) {
		if p.browser {
			s.cancelAccountBrowser()
		} else {
			closeIt()
		}
		if a.sheet == nil {
			return
		}
	}
	width := float32(640)
	if status.Username == "" || !owner {
		width = 420
	}
	pw := min(width, w-24)
	inner := pw - 34
	title := "Your Cookrew account"
	if status.Username != "" && !status.Locked {
		title = "Profile @" + status.Username
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(113).Background(ui.RGB(45, 42, 32).Alpha(.32)).
		AlignItems(ui.Center).Justify(ui.Center).OnClick(closeIt).Children(func() {
		ui.Column(c).Width(pw).Background(k.Card).Border(2, k.Rule).Shadow(6, 6, 0, 0, k.Gold).
			OnClick(func() {}).Label(title).Children(func() {
			ui.Row(c).FillWidth().Padding(14).AlignItems(ui.Center).Gap(8).Children(func() {
				ui.Text(c, title).Font(Serif).FontSize(24).TextColor(k.Ink).Grow(1)
				routeBtn(c, k, "✕", false, p.busy, closeIt).Label("Close account")
			})
			ui.Scroll(c).Key("account-" + p.tab + "-" + p.mode).Width(pw - 4).MaxHeight(max(80, h-95)).Children(func() {
				ui.Column(c).Width(pw-4).Padding(0, 15, 18, 15).Gap(10).Children(func() {
					switch {
					case a.problem != "":
						accountText(c, k, a.problem, inner)
						routeBtn(c, k, "Retry", false, false, s.refreshAccount)
					case !a.read:
						accountText(c, k, "Reading your account…", inner)
					case status.Locked:
						accountText(c, k, "Unlock this desktop to manage your account.", inner)
					case !owner:
						s.accountCompanion(c, k, inner)
					case accountRegistryMismatch(status):
						accountText(c, k, "This account was signed in at a different registry. Reconnect to that registry to manage it.", inner)
					case p.browser:
						accountText(c, k, "Waiting for your browser…", inner)
						routeBtn(c, k, "Cancel", false, false, s.cancelAccountBrowser)
					case status.SessionExpired:
						accountText(c, k, "Your session ended. Sign in again to continue.", inner)
						routeBtn(c, k, "Sign in again in browser", true, p.busy, func() { s.accountAction("browserResume", true) })
					case status.Username == "":
						s.accountSignIn(c, k, inner)
					default:
						s.accountSignedIn(c, k, inner)
					}
					if p.problem != "" {
						ui.Text(c, p.problem).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Width(inner)
					}
					if p.notice != "" {
						accountText(c, k, p.notice, inner)
					}
				})
			})
		})
	})
}

func accountText(c *ui.Context, k Ink, message string, w float32) {
	ui.Text(c, message).Font(Sans).FontSize(13).TextColor(k.Ink).Wrap().Width(w)
}

func accountField(c *ui.Context, k Ink, key, label string, value *string, secret, disabled bool) ui.Element {
	field := ui.TextInputBase(c.Key("account-field-"+key), value).Label(label).Placeholder(label).PlaceholderColor(k.Muted).
		Height(35).Padding(0, 8).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(3).Disabled(disabled)
	if secret {
		field.Password()
	}
	return field
}

func accountTabs(c *ui.Context, k Ink, current string, options []string, locked bool, selectTab func(string)) {
	ui.Column(c).FillWidth().Children(func() {
		ui.Row(c).FillWidth().Wrap().Children(func() {
			for _, label := range options {
				text, underline := k.Muted, ui.Transparent
				if current == label {
					text, underline = k.Ink, k.Gold
				}
				tab := ui.Column(c).Height(29).Label(label).Children(func() {
					ui.Text(c, Caps(label)).Height(26).Padding(5, 9).Font(Mono).FontSize(9).TextColor(text).NoWrap()
					ui.Box(c).FillWidth().Height(3).Background(underline)
				})
				if !locked {
					tab.OnClick(func() { selectTab(label) })
				}
			}
		})
		ui.Box(c).FillWidth().Height(2).Background(k.Rule)
	})
}

func (s *Store) accountIdentity(c *ui.Context, k Ink, face source.AccountFace) {
	ui.Row(c).FillWidth().Gap(12).AlignItems(ui.Center).Children(func() {
		s.account.sheetAvatar.draw(c, k, face, 42)
		ui.Column(c).Grow(1).Gap(2).Children(func() {
			if face.DisplayName != "" {
				ui.Text(c, face.DisplayName).Font(Serif).FontSize(20).TextColor(k.Ink)
			}
			ui.Text(c, "@"+face.Username).Font(Mono).FontSize(12).TextColor(k.Muted)
		})
	})
}

func (s *Store) accountCompanion(c *ui.Context, k Ink, w float32) {
	status := s.account.status
	if status.Username == "" {
		accountText(c, k, "This desktop has no Cookrew account.", w)
		return
	}
	s.accountIdentity(c, k, status.AccountFace)
	accountText(c, k, "Manage your profile, seats and requests on the desktop.", w)
}

func (s *Store) accountSignIn(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	if p.providerNaming {
		accountText(c, k, "Choose a Cookrew username for this provider account.", w)
		accountField(c, k, "provider-username", "Username", &p.username, false, p.busy).FillWidth()
		name := strings.TrimPrefix(strings.TrimSpace(p.username), "@")
		ui.Row(c).Gap(8).Children(func() {
			routeBtn(c, k, "Back", false, p.busy, func() { p.providerNaming, p.problem = false, ""; s.cancelAccountBrowser() })
			routeBtn(c, k, "Claim username", true, p.busy || name == "", func() { s.accountAction("oauthClaim", false, name) })
		})
		return
	}
	modes := []string{"Sign in", "Create account", "I have a code"}
	if status.Legacy != nil {
		modes = []string{"Set a password", "Sign in", "I have a code"}
	}
	mode := p.mode
	accountTabs(c, k, mode, modes, p.busy, func(next string) {
		p.mode, p.problem, p.password, p.code = next, "", "", ""
	})
	if mode == "I have a code" {
		accountText(c, k, "Enter the sign-in code from a device already on your account.", w)
		field := accountField(c, k, "join-code", "Sign-in code", &p.code, false, p.busy).FillWidth()
		code := normalizeAccountJoinCode(p.code)
		join := func() { s.accountAction("join", false, map[string]string{"code": code}) }
		if !p.busy && code != "" && field.Submitted() {
			join()
		}
		routeBtn(c, k, "Join this account", true, p.busy || code == "", join)
		return
	}
	if mode == "Set a password" && status.Legacy != nil {
		accountText(c, k, "Set a password for @"+status.Legacy.Handle+".", w)
	} else {
		accountField(c, k, "username", "Username", &p.username, false, p.busy).FillWidth()
	}
	pass := accountField(c, k, "password", "Password", &p.password, true, p.busy).FillWidth()
	ready := !p.busy && (strings.TrimSpace(p.username) != "" || mode == "Set a password") && p.password != ""
	if mode != "Sign in" {
		accountText(c, k, "Use at least 12 characters.", w)
		ready = ready && len(utf16.Encode([]rune(p.password))) >= 12
	}
	goLocal := func() {
		channel := map[string]string{"Sign in": "signIn", "Create account": "claim", "Set a password": "migrate"}[mode]
		s.accountAction(channel, false, map[string]string{"username": strings.TrimPrefix(strings.TrimSpace(p.username), "@"), "password": p.password})
	}
	if ready && pass.Submitted() {
		goLocal()
	}
	label := mode
	if mode == "Sign in" {
		label = "Sign in with password"
	}
	if mode == "Create account" {
		label = "Create with password"
	}
	if mode == "Set a password" {
		label = "Save password"
	}
	routeBtn(c, k, label, true, !ready, goLocal)
	if mode == "Set a password" {
		return
	}
	intent := "sign-in"
	if mode == "Create account" {
		intent = "create"
	}
	ui.Row(c).FillWidth().Gap(8).Wrap().Children(func() {
		routeBtn(c, k, mode+" in browser", false, p.busy, func() { s.accountAction("browserSignIn", true, intent, p.username) })
		for _, provider := range p.providers {
			routeBtn(c, k, "Continue with "+provider.Label, false, p.busy, func() {
				s.accountAction("browserSignIn", true, provider.ID, p.username)
			})
		}
	})
}

// normalizeAccountJoinCode follows shared/join-code.ts.
func normalizeAccountJoinCode(raw string) string {
	code := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || r == '·' || r == '\ufeff' {
			return -1
		}
		return unicode.ToUpper(r)
	}, raw)
	if len(code) == 9 && code[4] == '-' {
		code = code[:4] + code[5:]
	}
	if len(code) != 8 {
		return ""
	}
	for _, r := range code {
		if !strings.ContainsRune("23456789ABCDEFGHJKLMNPQRSTUVWXYZ", r) {
			return ""
		}
	}
	return code[:4] + "-" + code[4:]
}

func (s *Store) accountSignedIn(c *ui.Context, k Ink, w float32) {
	p := s.account.sheet
	accountTabs(c, k, p.tab, []string{accountProfile, accountDevices, accountRequests, "Workspaces", accountSeats}, p.busy, func(next string) {
		if next == p.tab {
			return
		}
		p.tab, p.operation, p.target, p.proof, p.confirm, p.problem, p.notice = next, "", "", "", "", "", ""
		p.loaded = false
		p.joinCode = accountJoinCode{}
		s.loadAccountTab()
	})
	if !p.loaded {
		if p.problem == "" {
			accountText(c, k, "Reading "+strings.ToLower(p.tab)+"…", w)
		} else {
			routeBtn(c, k, "Retry", false, p.busy, func() { p.problem = ""; s.loadAccountTab() })
		}
		return
	}
	switch p.tab {
	case accountProfile:
		s.accountProfileView(c, k, w)
	case accountDevices:
		s.accountDevicesView(c, k, w)
	case "Workspaces":
		s.accountWorkspacesView(c, k, w)
	case accountSeats:
		s.accountSeatsView(c, k, w)
	case accountRequests:
		s.accountRequestsView(c, k, w)
	}
}
