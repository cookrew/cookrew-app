package app

import (
	"context"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/onetime"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A BROWSER CARD IN THE SYSTEM'S OWN WEB VIEW (owner 12-07 11:47, option A,
// step 1: read-only high fidelity). While the desktop app is open and a card
// of this machine shows live, its page is drawn by the system's web view
// (WKWebView on a Mac) instead of the screencast's JPEG frames: sharp text,
// native scroll and typing. The card's Chrome (the daemon's) stays what the
// agents drive, and what a phone, a console and the app closed see: its line
// stays open under the web view, so its viewport keeps the card's size and
// the cast is there at once when the web view cannot show.
//
// The two engines are kept together three ways:
//   - the URL: the web view loads the card's (its active tab's), and a page
//     the person opens in the web view becomes the card's, so Chrome follows;
//   - the logins: the web view starts with Chrome's cookies, and those it
//     sets itself go back to Chrome (native_pages_desktop.go);
//   - the agents' cursors: drawn as the web view's children, over its page;
//     one on a row the page names ([data-use-target]) is placed on that row
//     where the web view lays it out (onNativePage).

// NativePages shows browser cards in the system's web view. The desktop app
// sets Store.Native, and so does the phone for the machine it reaches
// (native_pages_phone.go); the console in a browser has none.
type NativePages interface {
	// Show draws card's page w×h in its web view, as rounded as radius, with
	// over painted on top, and says true whenever something was drawn. A card
	// of this machine is never the cast (owner 12-07: 「desktop始终使用webview渲染，
	// 不走回退」): while its view is being made a still of it or the loading
	// sheet is drawn, while it loads the view itself, and under a sheet a
	// picture of it (frozen). False only when there is no web view to reach for
	// it (none here, the window closed).
	Show(c *ui.Context, card NativeCard, w, h, radius float32, frozen bool, over func()) bool
	// Failed is why the card's page could not load, "" while it loads or
	// loaded: said over the view.
	Failed(card string) string
	// Targets is where the card's page lays out each target now, in its
	// viewport's points, and that viewport's size; empty while not known.
	// A target is "line:<id>" (the board's row of that data-line) or a
	// data-use-label. Asking keeps them measured as it scrolls.
	Targets(card string, targets []string) (rects map[string]NativeRect, vw, vh float64)
	// Run does an agent's step in the card's web view (native_drive.go), off
	// the UI thread; an error when the card has no loaded web view here.
	Run(ctx context.Context, card string, op NativeOp) (any, error)
	// Held is the cards whose web view is loaded now, each with the address
	// it is on: where agents act while that is still the card's.
	Held() []NativeHold
}

// NativeShows is NativePages that show only some pages: a phone's web view
// cannot open a file of the Mac; a window shows of another machine entered in
// it only that machine's coboard (native_away.go).
type NativeShows interface{ Shows(url string) bool }

// nativeGivesWay is NativePages whose page of a card may give way to the cast when it could not
// load: another machine's board in this window (native_away.go).
type nativeGivesWay interface{ GaveWay(card string) bool }

// nativeShows is whether the store's web view shows url; else the cast does.
func (s *Store) nativeShows(url string) bool {
	if !nativeURL(url) {
		return false
	}
	f, ok := s.Native.(NativeShows)
	return !ok || f.Shows(url)
}

// NativeHold is a card whose web view is loaded, at the card's address URL.
// Unseen: it has been out of sight for a while, so its page may stand still.
type NativeHold struct {
	Card   string `json:"card"`
	URL    string `json:"url"`
	Unseen bool   `json:"unseen,omitempty"`
}

// NativeHandOver is NativePages that can give a card's Chrome what its web
// view is signed in with, now (off the UI thread): done before the card is
// handed back to an agent, whose steps may run in that Chrome.
type NativeHandOver interface {
	HandOver(ctx context.Context, card string)
}

// NativeRect is a target as the web view lays it out: its box, and the point
// a cursor parked on it stands at (a board row's Who cell).
type NativeRect struct{ X, Y, W, H, PX, PY float64 }

// NativeCard is what the web view of a card needs from the store.
type NativeCard struct {
	ID  string
	URL string
	// HTML, when set, is the page itself, loaded as is (a file artifact a
	// phone fetched, file_view.go): URL is then only its name, which a change of reloads it.
	HTML string
	// Sealed: the page stays where it was loaded. Every navigation it starts itself (a link, location=,
	// a meta refresh) is refused, so a page someone else sent cannot leave to tell anyone what it holds
	// (file_view.go · foreignPage). Loading another card's page is not its own navigation.
	Sealed bool
	// Away: the page is a file of another machine entered in this window, its bytes fetched here
	// (native_away.go). It is no card of this machine: its daemon is never told the view holds a
	// card, so no agent's step is sent to it.
	Away bool
	// Cookies is where the card's logins come from and go back to.
	Cookies source.CardCookies
	// Reach, when set, is the line to the machine the page is on, which is not this one (another
	// machine of the account entered in this window: native_away.go). URL is then an address of
	// THAT machine's loopback, its coboard: the view serves it here and hands each of the page's
	// requests over this line, as a phone shows a page of its Mac (native/phone_loopback.go).
	Reach source.MacLoopback
	// Navigated: the page went somewhere of itself (a link the person
	// clicked); the card follows, and Chrome with it — except to an address
	// spent when loaded (a sign-in's return, core/onetime), which Chrome
	// loading too would take from the person. It says whether the card is at
	// url now. UI thread.
	Navigated func(url string) bool
}

// nativeURL is whether a page can show in the web view: a web page, a file of
// this machine (the crew's reports and drafts, most of the browser cards:
// owner 12-07 「为什么只有TODO是高保真」), or a blank page, which the web view
// shows blank as well (owner 12-07: no cast for it, the same in both). A
// screen, a window or the app's own pages stay on the cast.
func nativeURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	switch u.Scheme {
	case "http", "https":
		return u.Host != ""
	case "file":
		return (u.Host == "" || u.Host == "localhost") && u.Path != "" && u.Path != "/"
	case "about":
		return u.Opaque == "blank"
	}
	return false
}

// nativeFor is the cast's web view, when the store has one for this card's
// page; nil when it never will (the console, a screen card, a remote one).
func (s *Store) nativeFor(v *castView) func(c *ui.Context, k Ink, w, h float32) bool {
	cookies, ok := s.src.(source.CardCookies)
	if s.Native == nil || !ok {
		return nil
	}
	return func(c *ui.Context, k Ink, w, h float32) bool {
		card := s.itemCard(v.id)
		if card == nil || card.Kind != "browser" || v.device != nil {
			return false
		}
		if card.CastOnly || !s.nativeWanted(card) {
			// The Mac's own Chrome, on the cast: on a phone unless the person
			// asked for its browser (phone_page_choice.go).
			return false
		}
		tab := activeBrowserTab(*card)
		if v.tab != "" && v.tab != tab.ID || !s.nativeShows(tab.URL) {
			return false
		}
		if f, ok := s.Native.(nativeGivesWay); ok && f.GaveWay(card.ID) {
			return false
		}
		nc := s.nativeCardOf(card.ID, tab, cookies)
		frozen := s.pagesHeld() // a sheet over the stage: never the cast, a picture of the view (native_held.go)
		radius := k.R(10)
		if s.bareDraw {
			radius = 0 // true full screen: edge to edge (art_full.go)
		}
		if s.Native.Show(c, nc, w, h, radius, frozen, func() { s.drawNativeCursors(c, card.ID, w, h) }) {
			if why := s.Native.Failed(card.ID); why != "" {
				nativeFailedLine(c, k, why, w, h)
			}
			return true
		}
		nativeLoading(c, k, w, h)
		return true
	}
}

// nativeCardOf is what a card's web view needs for its tab: the page, the
// logins, and the card following a link the person clicked in it.
func (s *Store) nativeCardOf(id string, tab CardTab, cookies source.CardCookies) NativeCard {
	tabID := tab.ID
	return NativeCard{ID: id, URL: tab.URL, Cookies: cookies, Navigated: func(to string) bool {
		now := s.itemCard(id)
		if now == nil || !nativeURL(to) || onetime.Address(to) {
			return false
		}
		s.patchBrowser(id, navigatePatch(*now, tabID, to))
		return true
	}}
}

// nativeLoading is a card's page before its web view draws one frame: the
// browser's mark, as the cast's own waiting sheet (cast.go · no picture yet).
func nativeLoading(c *ui.Context, k Ink, w, h float32) {
	ui.Box(c).Size(w, h).Radius(k.R(10)).Background(p6PhosBg).Clip().Children(func() {
		ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).AlignItems(ui.Center).Justify(ui.Center).Gap(8).Children(func() {
			ui.Box(c).Size(28, 28).Opacity(0.7).Children(func() {
				At(k.CrGlyph(c, "browser", p6PhosInk, 14), 0, 5)
			})
			ui.Text(c, Caps(p6StatusText["loading"])).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(p6PhosInk).NoWrap()
		})
	})
}

// nativeFailedLine says over the page why it could not load (a dead board
// port, a site that refused): the page stays the view's, the line is a note.
func nativeFailedLine(c *ui.Context, k Ink, why string, w, h float32) {
	_ = h
	if len(why) > 90 {
		why = why[:89] + "…"
	}
	ui.Box(c).Absolute().Left(10).Bottom(10).MaxWidth(w-20).Padding(6, 9).Radius(k.R(7)).
		Background(withAlpha(ui.RGB(0x20, 0x14, 0x0a), 0.88)).Children(func() {
		ui.Text(c, Caps("page did not load · "+why)).Font(Mono).FontSize(10).TextColor(ui.RGB(0xff, 0xd9, 0xb3)).NoWrap()
	})
}

// nativeKey is how the web view is asked for the row a cursor is on: a hold's
// by the board's row id, which no cut of its label can miss; one the page
// named by its label; "" for none.
func nativeKey(cur agentCursor) string {
	switch {
	case cur.Line != "":
		return "line:" + cur.Line
	case cur.Verb == holdVerb:
		return ""
	}
	return cur.Target
}

// drawNativeCursors draws a card's cursors over its web view, w×h: each on a
// named row where the web view lays that row out.
func (s *Store) drawNativeCursors(c *ui.Context, card string, w, h float32) {
	if s.cursorsOwnedByPage(card) {
		return
	}
	list := s.cursorsOn(card, c.Now())
	if len(list) == 0 {
		return
	}
	var keys []string
	for _, cur := range list {
		if k := nativeKey(cur); k != "" {
			keys = append(keys, k)
		}
	}
	var rects map[string]NativeRect
	var vw, vh float64
	if len(keys) > 0 {
		rects, vw, vh = s.Native.Targets(card, keys)
	}
	s.drawCursorList(c, onNativePage(list, rects, vw, vh), 0, 0, w, h)
}

// onNativePage is a card's cursors as the web view shows its page, which
// scrolls on its own: a cursor parked on a board hold stands only on its row
// as the web view measures it (its Who cell, the row outlined), and is not
// drawn until that row is measured; one on a row the page named moves with
// that row (its outline, and its point by as much), keeping the point and
// losing the outline where the web view has no such row. The rest keep their
// place in the viewport. A copy.
func onNativePage(list []agentCursor, rects map[string]NativeRect, vw, vh float64) []agentCursor {
	out := make([]agentCursor, 0, len(list))
	for _, cur := range list {
		key := nativeKey(cur)
		r, ok := rects[key]
		ok = ok && key != "" && vw > 0 && vh > 0
		box := fracBox{X: r.X / vw, Y: r.Y / vh, W: r.W / vw, H: r.H / vh}
		switch {
		case cur.Verb == holdVerb:
			if !ok {
				continue // never at the row of Chrome's viewport
			}
			px, py := r.PX/vw, r.PY/vh
			cur.X, cur.Y, cur.FromX, cur.FromY, cur.Box = px, py, px, py, &box
		case key == "" || cur.Box == nil:
		case !ok:
			cur.Box = nil
		default:
			dx, dy := box.X-cur.Box.X, box.Y-cur.Box.Y
			cur.X, cur.Y = cur.X+dx, cur.Y+dy
			cur.FromX, cur.FromY = cur.FromX+dx, cur.FromY+dy
			cur.Box = &box
		}
		out = append(out, cur)
	}
	return out
}
