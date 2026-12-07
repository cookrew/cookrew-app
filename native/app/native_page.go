package app

import (
	"net/url"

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
// sets Store.Native; the console and the phone have none.
type NativePages interface {
	// Show draws card's page w×h in its web view, as rounded as radius, with
	// over painted on top. False while it cannot (being made, first load, no
	// web view here): nothing is drawn and the caller shows the cast.
	Show(c *ui.Context, card NativeCard, w, h, radius float32, over func()) bool
	// Targets is where the card's page lays out each target named (by its
	// data-use-label) now, in its viewport's points, and that viewport's
	// size; empty while not known. Asking keeps them measured as it scrolls.
	Targets(card string, labels []string) (rects map[string][4]float64, vw, vh float64)
}

// NativeCard is what the web view of a card needs from the store.
type NativeCard struct {
	ID  string
	URL string
	// Cookies is where the card's logins come from and go back to.
	Cookies source.CardCookies
	// Navigated: the page went somewhere of itself (a link the person
	// clicked); the card follows, and Chrome with it. UI thread.
	Navigated func(url string)
}

// nativeURL is whether a page can show in the web view: a web page. A
// screen, a window, a file or the app's own pages stay on the cast.
func nativeURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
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
		tab := activeBrowserTab(*card)
		if v.tab != "" && v.tab != tab.ID || !nativeURL(tab.URL) {
			return false
		}
		id, tabID := card.ID, tab.ID
		nc := NativeCard{ID: id, URL: tab.URL, Cookies: cookies, Navigated: func(to string) {
			if now := s.itemCard(id); now != nil && nativeURL(to) {
				s.patchBrowser(id, navigatePatch(*now, tabID, to))
			}
		}}
		return s.Native.Show(c, nc, w, h, k.R(10), func() { s.drawNativeCursors(c, id, w, h) })
	}
}

// drawNativeCursors draws a card's cursors over its web view, w×h: each on a
// named row where the web view lays that row out.
func (s *Store) drawNativeCursors(c *ui.Context, card string, w, h float32) {
	list := s.cursorsOn(card, c.Now())
	if len(list) == 0 {
		return
	}
	var labels []string
	for _, cur := range list {
		if cur.Target != "" {
			labels = append(labels, cur.Target)
		}
	}
	var rects map[string][4]float64
	var vw, vh float64
	if len(labels) > 0 {
		rects, vw, vh = s.Native.Targets(card, labels)
	}
	s.drawCursorList(c, onNativePage(list, rects, vw, vh), 0, 0, w, h)
}

// onNativePage is a card's cursors as the web view shows its page: one on a
// row the page names moves with that row (its outline, and its point by as
// much), the row the web view lays out, which its scroll may put elsewhere
// than Chrome's; a row the web view does not have keeps the point and no
// outline. The rest keep their place in the viewport. A copy.
func onNativePage(list []agentCursor, rects map[string][4]float64, vw, vh float64) []agentCursor {
	out := append([]agentCursor(nil), list...)
	for i, cur := range out {
		if cur.Target == "" || cur.Box == nil {
			continue
		}
		r, ok := rects[cur.Target]
		if !ok || vw <= 0 || vh <= 0 {
			out[i].Box = nil
			continue
		}
		box := fracBox{X: r[0] / vw, Y: r[1] / vh, W: r[2] / vw, H: r[3] / vh}
		dx, dy := box.X-cur.Box.X, box.Y-cur.Box.Y
		out[i].X, out[i].Y = cur.X+dx, cur.Y+dy
		out[i].FromX, out[i].FromY = cur.FromX+dx, cur.FromY+dy
		out[i].Box = &box
	}
	return out
}
