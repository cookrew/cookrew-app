package app

import (
	"encoding/json"

	"github.com/egoist/mygo/ui"
)

// A PHONE SHOWS A BROWSER CARD AS THE MAC'S PAGE (owner 12-20 02:05 「默认走串流」;
// native/REMOTE-BROWSER.md). Two ways to see a card of the Mac on a phone:
//
//   - A, the Mac's page (the default): the cast of the card's own Chrome. One
//     session: what the person signs in to there is the Mac's, for the agents
//     as much as for them, whatever the site keeps its login in (cookies,
//     localStorage, IndexedDB) and whatever it binds it to (UA, IP).
//   - B, this phone's browser (asked for by hand, per card, until the app
//     closes): the phone's own web view with the card's cookies, and its
//     cookies handed back (native_pages_phone.go). For reading: native
//     scrolling, the site's mobile layout. And the way to a passkey, which a
//     headless Chrome on the Mac has no authenticator for.
//
// A card an agent hands to the person (`cookrew browser handoff`: a password,
// a code, a CAPTCHA) goes back to A the moment the handoff opens, and its
// phone web view goes (its logins handed back first): a second browser on the
// same pending sign-in is how a 2FA was lost before (efe5fbc26). The person
// can explicitly pick B in the handoff strip before signing in, for a passkey
// or if the Mac's page cannot load. Repeated handoff updates keep that choice;
// the phone's navigations are never replayed in Chrome (cardFollows=false).
//
// What 624d250df took out (12-10 "desktop-session-only") is not this: that cast
// was view-only until Take control, and the Mac refused every cookie of the
// card while the sign-in page still opened in the phone's web view. Here the
// cast takes touches and keys at once (no control gate), and B, when chosen,
// still hands its logins back to the Mac.

// NativeOptIn is NativePages whose web view a card opens only when the person
// asks for it on that card (a phone): OptIn says true.
type NativeOptIn interface{ OptIn() bool }

// NativeLetGo is NativePages that can let one card's web view go now, its
// logins handed back to the card's Chrome first (UI thread).
type NativeLetGo interface{ LetGo(card string) }

// phoneChoice is whether this device's web view is the person's to ask for (a phone).
func (s *Store) phoneChoice() bool {
	f, ok := s.Native.(NativeOptIn)
	return ok && f.OptIn()
}

// nativeWanted is whether card may show in this device's web view: always on
// a desktop (its own cards: owner 12-07), on a phone only once asked for.
func (s *Store) nativeWanted(card *Card) bool {
	if card == nil {
		return false
	}
	if !s.phoneChoice() {
		return true
	}
	return s.phonePages[card.ID]
}

// setPhonePage turns this phone's browser on or off for a card (UI thread).
// Off lets its web view go at once, so the card's logins reach the Mac now
// and no second browser stays on the page the Mac's cast shows.
func (s *Store) setPhonePage(id string, on bool) {
	if on {
		if s.phonePages == nil {
			s.phonePages = map[string]bool{}
		}
		s.phonePages[id] = true
		return
	}
	delete(s.phonePages, id)
	if f, ok := s.Native.(NativeLetGo); ok {
		f.LetGo(id)
	}
}

// applyHandoffs takes the owner's open handoffs, the whole list (source ·
// HandoffsChanged). A card whose handoff has just opened goes back to the
// Mac's page; one that stays handed over keeps whatever the person chose since.
func (s *Store) applyHandoffs(payload json.RawMessage) {
	var list []handoff
	if json.Unmarshal(payload, &list) != nil {
		return
	}
	now := make(map[string]bool, len(list))
	kept := make([]handoff, 0, len(list))
	for _, h := range list {
		if h.CardID != "" && !now[h.CardID] {
			now[h.CardID] = true
			kept = append(kept, h)
		}
	}
	s.handoffs = kept
	for id := range now {
		if !s.handedOver[id] && s.phonePages[id] {
			s.setPhonePage(id, false)
		}
	}
	s.handedOver = now
}

// phonePageShows is whether the card's page could be in this phone's browser:
// a page its web view opens (not a file of the Mac, not a loopback it cannot reach).
func (s *Store) phonePageShows(card *Card, url string) bool {
	return s.phoneChoice() && card != nil && card.Kind == "browser" && !card.CastOnly && s.nativeShows(url)
}

// Words of the two ways, so a person can tell them apart.
const (
	phonePageOpen     = "Phone browser"
	phonePageOpenTip  = "Open this page in this phone's own browser, for reading. Sign in on the Mac's page instead: a login made here may not reach the Mac. A passkey works only here."
	phonePageBack     = "Mac's page"
	phonePageBackTip  = "Back to the Mac's page: the card's own Chrome, live. What you sign in to there stays on the Mac."
	phonePageHandNote = "Sign in here: this is the Mac's Chrome, and the login stays on the Mac."
)

// phonePageButton is the frame's way between the two (beside Open in your
// browser): nothing where this device has no choice to make.
func (s *Store) phonePageButton(c *ui.Context, k Ink, card *Card, url string) {
	if !s.phonePageShows(card, url) {
		return
	}
	id, on := card.ID, s.phonePages[card.ID]
	label, tip := phonePageOpen, phonePageOpenTip
	if on {
		label, tip = phonePageBack, phonePageBackTip
	}
	b := ui.Box(c).Height(30).Padding(0, 10).Radius(k.R(6)).Border(1, ui.RGBA(255, 255, 255, 0.4)).Background(ui.RGBA(0, 0, 0, 0.55)).AlignItems(ui.Center).Justify(ui.Center)
	tapFeel(b.Key("browser-phone-page").Label(label).Tooltip(tip).Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(12).FontWeight(600).TextColor(ui.RGB(255, 255, 255)).NoWrap()
	}).OnClick(func() { s.setPhonePage(id, !on) }), k.Ink, k.R(6))
}

// phonePageHandoffChoice lives above the page, so a verification screen or an
// unloaded web view cannot cover it. Never switch browsers based on page content.
func (s *Store) phonePageHandoffChoice(c *ui.Context, k Ink, card Card, w, top float32) float32 {
	if card.Artifact != nil || !s.phonePageShows(&card, activeBrowserTab(card).URL) {
		return 0
	}
	id, on := card.ID, s.phonePages[card.ID]
	label, note, tip := "Use phone browser", "Verification not loading?", "Switch before signing in. Then finish verification in the phone browser."
	if on {
		label, note, tip = phonePageBack, "Finish signing in on this phone.", "Switch back to the Mac's page. You may have to start signing in again."
	}
	const tall = 44
	ui.Row(c.Key("handoff-phone-browser-"+id)).Absolute().Left(0).Top(top).Size(w, tall).
		Padding(0, 10, 0, 12).Gap(8).AlignItems(ui.Center).Background(k.WaitFill).Children(func() {
		ui.Text(c, note).Font(Sans).FontSize(12).TextColor(k.OnWait).MaxLines(2).Grow(1).Shrink(1).MinWidth(0)
		tapFeel(ui.Row(c.Key("handoff-phone-choice")).Height(34).Padding(0, 11).Radius(k.R(14)).AlignItems(ui.Center).
			Border(1, k.OnWait.Alpha(0.55)).Label(label).Tooltip(tip).Children(func() {
			ui.Text(c, label).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.OnWait).NoWrap()
		}).OnClick(func() { s.setPhonePage(id, !on) }), k.OnWait, k.R(14))
	})
	return tall
}

// phonePageHandNoteOn says, over a handed-over card on the Mac's page, where the login goes.
func (s *Store) phonePageHandNoteOn(c *ui.Context, k Ink, card *Card, w float32) {
	// A file's card is no page of the Mac's Chrome: a ticket's table is in this device's own view.
	if card == nil || card.File != nil || !s.handedOver[card.ID] || !s.phoneChoice() || s.phonePages[card.ID] {
		return
	}
	ui.Box(c).Absolute().Left(8).Top(8).MaxWidth(w-16).Padding(6, 9).Radius(k.R(7)).ZIndex(3).
		Background(ui.RGBA(0, 0, 0, 0.7)).Key("browser-handoff-note").Children(func() {
		ui.Text(c, phonePageHandNote).Font(Sans).FontSize(12).TextColor(ui.RGB(255, 255, 255))
	})
}
