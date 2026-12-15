package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// M17 · account/LinkRows.tsx (and LinkedAccountRows): the SECURITY tab's
// sign-in links — the providers this account signs in with (REMOVE, or LINK
// AGAIN when one was paused), the ones it could add (LINK), the recovery
// code's way in, the email the account verified, the first password, the lock's
// password, the passcode and Touch ID — each act under the account's own proof.

const (
	m17LinkSignIn = "SIGN-IN"
	m17LinkEmail  = "EMAIL"
	m17LinkLock   = "LOCK"
	m17LinkRescue = "RESCUE"
	m17LinkPass   = "PASSWORD"
)

// m17LinkedProvider is shared/oauth.ts · LinkedProvider.
type m17LinkedProvider struct {
	Provider string  `json:"provider"`
	Login    *string `json:"login"`
	LinkedAt float64 `json:"linkedAt"`
	Paused   bool    `json:"paused"`
}

// m17VerifiedEmail is shared/oauth.ts · VerifiedEmail.
type m17VerifiedEmail struct {
	Address    string `json:"address"`
	Via        string `json:"via"`
	VerifiedAt float64
}

// m17ProviderLabel is shared/oauth.ts · PROVIDER_LABEL.
var m17ProviderLabel = map[string]string{"github": "GitHub", "google": "Google"}

func m17ProviderWord(id string) string {
	if word, ok := m17ProviderLabel[id]; ok {
		return word
	}
	return id
}

// m17LinkAsking is what a row wants before it acts: the provider, the verb, and
// whether a rescue code stands in for a lost provider.
type m17LinkAsking struct {
	Provider string
	Verb     string // link | unlink
	Rescue   bool
}

type m17LinkPasscode struct{ current, next, confirm string }

type m17Links struct {
	read      bool
	reading   bool
	links     []m17LinkedProvider
	email     *m17VerifiedEmail
	offers    []accountProvider
	asking    *m17LinkAsking
	current   string
	busy      bool
	tripping  bool
	problem   string
	passcode  *m17LinkPasscode
	first     *m17LinkPasscode
	typed     string
	touchBusy bool
}

// m17LinksOf is the tab's state, read once: the profile's links and verified
// email, and the providers this registry offers.
func (s *Store) m17LinksOf() *m17Links {
	l := &s.accountLinks
	owner, ok := s.src.(source.AccountOwner)
	if !ok || l.read || l.reading {
		return l
	}
	l.reading = true
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		var profile struct {
			Links []m17LinkedProvider `json:"links"`
			Email *m17VerifiedEmail   `json:"email"`
		}
		if data, err := owner.AccountCall(ctx, "profile"); err == nil {
			var held struct {
				Value struct {
					Links []m17LinkedProvider `json:"links"`
					Email *m17VerifiedEmail   `json:"email"`
				} `json:"value"`
			}
			if json.Unmarshal(data, &held) == nil {
				profile.Links, profile.Email = held.Value.Links, held.Value.Email
			}
		}
		offers, _ := accountRead[[]accountProvider](ctx, owner, "oauthProviders", false)
		s.update(func() {
			l.reading, l.read = false, true
			l.links, l.email, l.offers = profile.Links, profile.Email, offers
		})
	}()
	return l
}

// m17LinkCall is browser-auth-store.ts · linkCallFor: an unlink never opens a
// browser; a link goes to the page when the bridge offers one.
func (l *m17Links) linkChannel(verb string) string {
	if verb == "unlink" {
		return "oauthUnlink"
	}
	return "oauthLink"
}

// m17LinkedRows is LinkRows: the tab's rows and whatever form is open.
func (s *Store) m17LinkedRows(c *ui.Context, k Ink, w float32, closeIt func()) {
	l := s.m17LinksOf()
	a := &s.account
	// The first read lands a frame later: the tab says it is reading.
	if !l.read && l.reading {
		accountHint(c, k, "Reading this account’s sign-in links…", "dim", w)
		return
	}
	row := func(kind, label, state, button string, primary, disabled bool, act func()) {
		// LinkRows.tsx draws its rows with FactorRows' Row (.cr-acct-secrow): the
		// kind's column, the label in body type, the state boxed, the act bare
		// (a gs-ghost on a row) or amber (gs-primary).
		tone := map[bool]string{true: "primary", false: "act"}[primary]
		ui.Column(c).Width(w).Label(kind + " " + label).Children(func() {
			ui.Box(c).Width(w).Padding(9, 0).Children(func() {
				p1RowHead(c, k, w, kind, label, func() {
					if state != "" {
						p1State(c, k, state, false)
					}
					if button != "" {
						p1Btn(c, k, button, tone, disabled, act)
					}
				})
			})
			ui.Box(c).Width(w).Height(1).Background(k.Hair2)
		})
	}
	// The links this account has.
	for _, link := range l.links {
		link := link
		label := m17ProviderWord(link.Provider)
		if link.Login != nil && *link.Login != "" {
			label += " · " + *link.Login
		}
		state := ""
		button, primary := "REMOVE", false
		if link.Paused {
			state, button, primary = "PAUSED", "LINK AGAIN", true
		}
		verb := map[bool]string{true: "link", false: "unlink"}[link.Paused]
		row(m17LinkSignIn, label, state, button, primary, l.busy, func() { s.m17LinkPress(m17LinkAsking{Provider: link.Provider, Verb: verb}) })
	}
	// The ones it could add.
	for _, offer := range l.offers {
		offer := offer
		if m17Linked(l.links, offer.ID) {
			continue
		}
		row(m17LinkSignIn, "Sign in with "+m17ProviderWord(offer.ID), "", "LINK", false, l.busy, func() {
			s.m17LinkPress(m17LinkAsking{Provider: offer.ID, Verb: "link"})
		})
	}
	// A passwordless account that loses its provider gets in with a code.
	offered := m17Offered(l)
	if a.status.Passwordless && len(offered) > 0 && l.asking == nil && len(l.links) == 0 {
		row(m17LinkRescue, "Lost access to your provider?", "", "USE A CODE", false, l.busy, func() {
			l.asking = &m17LinkAsking{Provider: offered[0].ID, Verb: "link", Rescue: true}
		})
	}
	// The form a row opened: the password, or the code.
	if ask := l.asking; ask != nil {
		why := "Type your password to " + ask.Verb + " " + m17ProviderWord(ask.Provider) + "."
		kind := "password"
		if ask.Rescue {
			why = cp("PROVIDER_COPY.LOST_PROVIDER_WHY") + " Linking " + m17ProviderWord(ask.Provider) + "."
			kind = "text"
		}
		// The sheet's own small label, in its words (gs-label): the sentence is read, not a heading.
		ui.Text(c, why).Font(k.mono()).FontSize(11).LineHeight(1.35).TextColor(k.InkSoft).Width(w).Wrap().Label(why)
		held := map[bool]string{true: "recovery code", false: "account password"}[ask.Rescue]
		in := imeTextInputBase(c.Key("link-pass"), &l.current).Placeholder(held).Font(k.mono()).FontSize(13).TextColor(k.Ink).Width(w - 8).
			Label(held)
		_ = kind
		if in.Submitted() && l.current != "" {
			s.m17LinkRun(*ask, l.current)
		}
		ui.Row(c).Gap(10).Children(func() {
			acctBtn(c, k, "CONTINUE", "primary", l.busy || l.current == "", func() { s.m17LinkRun(*ask, l.current) })
			acctBtn(c, k, "CANCEL", "ghost", false, func() { l.asking, l.current = nil, "" })
		})
	}
	if l.tripping && l.asking == nil {
		accountHint(c, k, cp("PROVIDER_COPY.WAITING"), "dim", w)
		acctBtn(c, k, "CANCEL", "ghost", false, func() { l.tripping = false })
	}
	if l.email != nil {
		row(m17LinkEmail, l.email.Address, "Verified by "+m17ProviderWord(l.email.Via), "", false, true, nil)
	}
	// No account password yet.
	if a.status.Passwordless && l.first == nil {
		row(m17LinkPass, "No account password yet — set one to enter your machines and unlock with it", "", "SET", false, l.busy, func() {
			l.first = &m17LinkPasscode{}
		})
	}
	if f := l.first; f != nil {
		accountLabel(c, k, "New account password")
		imeTextInputBase(c.Key("first-pass"), &f.next).Placeholder("new account password").Font(k.mono()).FontSize(13).TextColor(k.Ink).Width(w - 8)
		accountLabel(c, k, "New account password again")
		imeTextInputBase(c.Key("first-pass-2"), &f.confirm).Placeholder("new account password again").Font(k.mono()).FontSize(13).TextColor(k.Ink).Width(w - 8)
		ui.Row(c).Gap(10).Children(func() {
			acctBtn(c, k, "SET", "primary", l.busy || !m17FirstPasswordCanGo(f.next, f.confirm), func() { s.m17SaveFirstPassword() })
			acctBtn(c, k, "CANCEL", "ghost", false, func() { l.first = nil })
		})
	}
	// The lock, waiting for the account's password once.
	if a.status.LockWaits == "type-password" && !a.status.Passwordless {
		accountHint(c, k, cp("PROVIDER_COPY.LOCK_WAITS_TYPE"), "dim", w)
		imeTextInputBase(c.Key("lock-adopt"), &l.typed).Font(k.mono()).FontSize(13).TextColor(k.Ink).Width(w - 8)
		acctBtn(c, k, "TURN THE LOCK ON", "primary", l.busy || l.typed == "", s.m17AdoptPassword)
	}
	if a.status.LockWaits == "set-password" {
		accountHint(c, k, cp("PROVIDER_COPY.LOCK_WAITS_SET"), "dim", w)
	}
	if a.status.UnlockBy == "passcode" {
		row(m17LinkLock, machineCopy("This Mac unlocks with a passcode", hostPlatformOf(false)), "", "CHANGE", false, false, func() {
			l.passcode = &m17LinkPasscode{}
		})
	}
	if pc := l.passcode; pc != nil {
		accountLabel(c, k, "Current passcode")
		imeTextInputBase(c.Key("pc-current"), &pc.current).Placeholder("current passcode").Font(k.mono()).FontSize(13).TextColor(k.Ink).Width(w - 8)
		accountLabel(c, k, "New passcode")
		imeTextInputBase(c.Key("pc-next"), &pc.next).Placeholder("new passcode").Font(k.mono()).FontSize(13).TextColor(k.Ink).Width(w - 8)
		accountLabel(c, k, "New passcode again")
		imeTextInputBase(c.Key("pc-confirm"), &pc.confirm).Placeholder("new passcode again").Font(k.mono()).FontSize(13).TextColor(k.Ink).Width(w - 8)
		ui.Row(c).Gap(10).Children(func() {
			acctBtn(c, k, "SAVE", "primary", l.busy || !m17PasscodeCanGo(pc.next, pc.confirm), func() { s.m17SavePasscode() })
			acctBtn(c, k, "CANCEL", "ghost", false, func() { l.passcode = nil })
		})
	}
	if a.status.TouchID.Available {
		button, act := "TURN ON", true
		if a.status.TouchID.On {
			button, act = "TURN OFF", false
		}
		row(m17LinkLock, "Unlock with Touch ID", "", button, false, l.touchBusy, func() { s.m17SetTouchID(act) })
	}
	if l.problem != "" {
		ui.Text(c, l.problem).Font(k.mono()).FontSize(11).TextColor(k.Wait).Width(w).Wrap().Label(l.problem)
	}
	_ = closeIt
}

// m17Linked is whether the account already links a provider.
func m17Linked(links []m17LinkedProvider, id string) bool {
	for _, link := range links {
		if link.Provider == id {
			return true
		}
	}
	return false
}

// m17Offered is the providers it could add.
func m17Offered(l *m17Links) []accountProvider {
	var out []accountProvider
	for _, offer := range l.offers {
		if !m17Linked(l.links, offer.ID) {
			out = append(out, offer)
		}
	}
	return out
}

// m17PasscodeCanGo and m17FirstPasswordCanGo are provider-store.ts' two
// checks: six characters for a passcode, twelve for the account's password (a
// sentence works), typed the same twice. Length is the page's (UTF-16 units).
func m17PasscodeCanGo(next, confirm string) bool {
	return jsLen(next) >= 6 && next == confirm
}

func m17FirstPasswordCanGo(next, confirm string) bool {
	return jsLen(next) >= 12 && next == confirm
}

// m17LinkPress is press: a passwordless account links with its provider alone.
func (s *Store) m17LinkPress(target m17LinkAsking) {
	l := &s.accountLinks
	if l.busy {
		return
	}
	if s.account.status.Passwordless && target.Verb == "link" {
		s.m17LinkRun(target, "")
		return
	}
	l.problem, l.current, l.asking = "", "", &target
}

// m17LinkRun is run: one call at the registry through the page, under the
// account's proof (a password, or the rescue code that stands in for a lost
// provider), and the rows read again when it took.
func (s *Store) m17LinkRun(target m17LinkAsking, typed string) {
	l := &s.accountLinks
	owner, ok := s.src.(source.AccountOwner)
	if !ok || l.busy {
		return
	}
	l.busy, l.tripping, l.problem = true, true, ""
	body := map[string]any{"provider": target.Provider}
	if typed != "" {
		if target.Rescue {
			body["rescue"] = typed
		} else {
			body["current"] = typed
		}
	}
	channel := l.linkChannel(target.Verb)
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 8*time.Minute)
		defer cancel()
		data, err := owner.AccountCall(ctx, channel, body)
		problem, cancelled := "", false
		if err != nil {
			problem = "That did not go through. Try again."
		} else if r, readErr := readReply(data, nil); readErr == nil && !r.ok() {
			// A cancelled trip says nothing: the form stays, as it was.
			if r.Reason == "cancelled" {
				cancelled = true
			} else if said := providerRefusal(r.Reason, r.Message); said != "" {
				problem = said
			} else {
				problem = "That did not go through. Try again."
			}
		}
		s.update(func() {
			l.busy, l.tripping = false, false
			if cancelled {
				return
			}
			if problem != "" {
				l.problem = problem
				return
			}
			l.current, l.asking, l.read = "", nil, false
		})
	}()
}

// m17SavePasscode is savePasscode: the new passcode, under the current one.
func (s *Store) m17SavePasscode() {
	l := &s.accountLinks
	pc := l.passcode
	owner, ok := s.src.(source.AccountOwner)
	if !ok || pc == nil || l.busy || !m17PasscodeCanGo(pc.next, pc.confirm) {
		return
	}
	l.busy, l.problem = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		data, err := owner.AccountCall(ctx, "setPasscode", map[string]string{"next": pc.next, "current": pc.current})
		problem := ""
		if err != nil {
			problem = "That did not go through. Try again."
		} else if r, readErr := readReply(data, nil); readErr == nil && !r.ok() {
			problem = providerRefusal(r.Reason, r.Message)
		}
		s.update(func() {
			l.busy = false
			if problem != "" {
				l.problem = problem
				return
			}
			l.passcode = nil
			s.refreshAccount()
		})
	}()
}

// m17SaveFirstPassword is saveFirstPassword: the account's first password.
func (s *Store) m17SaveFirstPassword() {
	l := &s.accountLinks
	f := l.first
	owner, ok := s.src.(source.AccountOwner)
	if !ok || f == nil || l.busy || !m17FirstPasswordCanGo(f.next, f.confirm) {
		return
	}
	l.busy, l.tripping, l.problem = true, true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		data, err := owner.AccountCall(ctx, "setPassword", map[string]string{"current": "", "next": f.next})
		problem := ""
		if err != nil {
			problem = "The password could not be set. Try again."
		} else if r, readErr := readReply(data, nil); readErr == nil && !r.ok() {
			problem = providerRefusal(r.Reason, r.Message)
		}
		s.update(func() {
			l.busy, l.tripping = false, false
			if problem != "" {
				l.problem = problem
				return
			}
			l.first = nil
			s.refreshAccount()
		})
	}()
}

// m17AdoptPassword is adopt: the account's password, typed here once, turns the
// lock on.
func (s *Store) m17AdoptPassword() {
	l := &s.accountLinks
	owner, ok := s.src.(source.AccountOwner)
	if !ok || l.busy || l.typed == "" {
		return
	}
	typed := l.typed
	l.busy, l.problem = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		data, err := owner.AccountCall(ctx, "adoptPassword", typed)
		problem := ""
		if err != nil {
			problem = "That could not be checked. Try again."
		} else if r, readErr := readReply(data, nil); readErr == nil && !r.ok() {
			problem = providerRefusal(r.Reason, r.Message)
		}
		s.update(func() {
			l.busy = false
			l.typed = ""
			if problem != "" {
				l.problem = problem
				return
			}
			s.refreshAccount()
		})
	}()
}

// m17SetTouchID is toggleTouchId.
func (s *Store) m17SetTouchID(on bool) {
	l := &s.accountLinks
	owner, ok := s.src.(source.AccountOwner)
	if !ok || l.busy {
		return
	}
	l.busy, l.touchBusy, l.problem = true, true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		data, err := owner.AccountCall(ctx, "setTouchId", on)
		problem := ""
		if err != nil {
			problem = "Touch ID did not answer. Try again."
		} else if r, readErr := readReply(data, nil); readErr == nil && !r.ok() {
			problem = providerRefusal(r.Reason, r.Message)
		}
		s.update(func() {
			l.busy, l.touchBusy = false, false
			if problem != "" {
				l.problem = problem
				return
			}
			s.refreshAccount()
		})
	}()
}
