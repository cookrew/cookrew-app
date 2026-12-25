//go:build !js

package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"log"
	"net/url"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/onetime"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// THE SYSTEM'S WEB VIEW FOR A BROWSER CARD (app/native_page.go): one web view
// per card, in a session of its own, kept (hidden, its page alive) while the
// card is off screen; at most nativeKeep of them.
//
// A web view lives in a window and closes with it, and the desktop's window is
// not for life: a switch between Glass and another skin opens a new one and
// closes the old (main.go · openDesktop). So the window is asked for every
// time (current), never kept: once it is another, every web view of the old
// one is let go (its logins handed back first) and the card shows its cast
// until a web view of the new window has loaded.

const (
	nativeKeep        = 6
	nativeMeasureTick = 150 * time.Millisecond
	nativeSaveAfter   = 1500 * time.Millisecond
	nativeUserNavFor  = 10 * time.Second
	// nativeCookieSets is how many cookies are being set in a view's session at
	// once. One at a time, each waited for on the UI thread, a card's 150 took
	// 1 s (6 s in a web engine just started) before its page began to load;
	// together they take 40 ms (measured 12-20).
	nativeCookieSets = 16
)

// nativeEnabled: on a Mac by default (WKWebView, the engine this step was
// checked on) and on a phone (its only way to show a card's real page:
// native_pages_phone.go); elsewhere only when COOKREW_NATIVE_BROWSER=1. =0
// turns it off.
func nativeEnabled() bool {
	switch os.Getenv("COOKREW_NATIVE_BROWSER") {
	case "0":
		return false
	case "1":
		return true
	}
	return runtime.GOOS == "darwin" || runtime.GOOS == "ios" || runtime.GOOS == "android"
}

// nativePages is the desktop's web views, in whichever window getWin says is the desktop's now.
func nativePages(ctx context.Context, getWin func() *mygo.Window) app.NativePages {
	if !nativeEnabled() {
		return nil
	}
	n := newNativeSet(ctx, func() nativeHost {
		if w := getWin(); w != nil {
			return cardHost(w)
		}
		return nil
	})
	n.keep, n.follows = cardKeep, cardFollows
	return n
}

// nativeHost is a window web views are made in. Two are the same window when ==.
type nativeHost interface {
	// NewView makes a web view for card, in its own persistent session.
	NewView(card string) (nativeView, error)
	// Update runs fn on the UI thread, and draws a frame after.
	Update(fn func())
}

// nativeView is one card's web view and its session.
type nativeView interface {
	Element(c *ui.Context) ui.Element
	LoadURL(url string) error
	// LoadHTML loads a page given whole (no address to fetch it from).
	LoadHTML(html, base string)
	Eval(ctx context.Context, js string) (any, error)
	SetCookie(c source.CardCookie) error
	Cookies() ([]source.CardCookie, error)
	// Listen hears the page: its first DOM, a navigation the person started,
	// one that committed, a load that finished, and its process gone.
	Listen(h viewHooks)
	Destroy()
	Gone() bool
	// Press clicks x,y of the page's viewport with a real input event (a
	// trusted click); placed is false when the view is not laid out on screen.
	Press(x, y float64) (placed bool, err error)
	// Capture is what the view shows, as PNG.
	Capture() ([]byte, error)
}

// seenView is a view that can tell whether its page counts as visible to its
// engine (a Mac's); known is false where that cannot be asked.
type seenView interface{ Seen() (seen, known bool) }

// cookieBatch is a view whose cookies are set many at once (a phone's store,
// one call to its system per site); it answers those it set.
type cookieBatch interface {
	SetCookies(list []source.CardCookie) []source.CardCookie
}

// macReacher is a view that serves the loopback pages of the card's machine itself
// (phone_loopback.go · macPages), over the line to that machine: a phone's every
// card, and on a desktop a page of another machine entered in its window.
type macReacher interface{ ReachMac(mac source.MacLoopback) }

// sharedStore is a view whose cookies live in the app's own store, which
// outlives it and answers off the UI thread only (a phone: no named sessions).
type sharedStore interface{ SharedStore() }

type viewHooks struct {
	ready func()
	// willGo hears a navigation the page starts itself; false refuses it.
	willGo   func(userInitiated bool) bool
	went     func(url string)
	loaded   func()
	procGone func()
	failed   func(reason string)
}

func newNativeSet(ctx context.Context, current func() nativeHost) *nativeSet {
	n := &nativeSet{ctx: ctx, current: current, keep: nativeKeep, follows: true, pages: map[string]*nativePage{}, asks: map[string]*nativeMeasure{}, held: map[string]nativeHeld{}, stills: map[string]nativeStill{}}
	go n.measureLoop()
	return n
}

type nativeSet struct {
	ctx     context.Context
	current func() nativeHost
	keep    int                    // web views kept at most (one on a phone: its one cookie store)
	follows bool                   // the card's Chrome follows the person's steps in the view (cardFollows)
	on      nativeHost             // the window the views in pages were made in (UI thread)
	pages   map[string]*nativePage // UI thread only
	stills  map[string]nativeStill // the last picture of each card's view, by card (UI thread; native_always.go)

	mu   sync.Mutex
	asks map[string]*nativeMeasure // where the rows are, by card (measureLoop)
	held map[string]nativeHeld     // the cards whose view is loaded, by card (native_drive_desktop.go)
}

type nativePage struct {
	card    string
	host    nativeHost // the window its view is (being) made in
	view    nativeView
	making  bool
	ready   bool         // its first page's DOM is in: it may show
	placed  bool         // a frame has laid its view out at a size: made, it is 0×0 until then
	want    string       // the address its page is on, or on its way to
	loads   atomic.Int64 // how many addresses it was sent to (load)
	loading sync.Mutex   // held while the latest is given to the view
	asked   string       // the card's own address as last seen here: only a change of it moves the view
	shownAt time.Time    // the last frame that showed it
	cookies source.CardCookies
	// reach is the line to the machine the page is on, when that is not this one
	// (app.NativeCard.Reach): its loopback pages are served here over it.
	reach   source.MacLoopback
	follow  func(string) bool
	userNav time.Time // when the person last started a navigation in it
	dropped bool
	failed  string // why its page could not load; "" while it loads or loaded (native_always.go)
	// sealed: its page may not navigate of itself (app.NativeCard.Sealed); read on the web view's thread.
	sealed atomic.Bool
	// away: a file of another machine entered in this window (app.NativeCard.Away). It is no card of
	// this machine's: never said to its daemon as held, so no agent's step comes for it.
	away bool
	// A sheet over the stage (native_always.go · frozen): since when, and a picture being taken.
	frozenSince time.Time
	capturing   bool

	mu     sync.Mutex
	synced map[string]string // cookie key → value both engines had at the last sync
	save   *time.Timer
	// storageSent is the page storage last handed back (native_seed.go · pushStorage).
	storageSent string
}

// setCookies is Show (UI thread) giving the page the card's cookie link; it
// is read off the UI thread (pull, push), so under mu.
func (p *nativePage) setCookies(c source.CardCookies) {
	p.mu.Lock()
	p.cookies = c
	p.mu.Unlock()
}

// setReach is Show giving the page the line to its machine, when that is another.
func (p *nativePage) setReach(mac source.MacLoopback) {
	p.mu.Lock()
	p.reach = mac
	p.mu.Unlock()
}

// macLine is the line the card's loopback pages cross to their machine; nil when
// they are this machine's own (a desktop's own cards). On a phone every card is
// far (cardFar), and the line is the card's cookie link's.
func (p *nativePage) macLine() source.MacLoopback {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.reach != nil {
		return p.reach
	}
	if !cardFar {
		return nil
	}
	mac, _ := p.cookies.(source.MacLoopback)
	return mac
}

// cardCookies is the card's cookie link, from any goroutine.
func (p *nativePage) cardCookies() source.CardCookies {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.cookies
}

type nativeMeasure struct {
	view    nativeView
	labels  []string
	askedAt time.Time
	busy    bool
	rects   map[string]app.NativeRect
	vw, vh  float64
}

// update runs fn on the UI thread of the desktop's window now.
func (n *nativeSet) update(fn func()) {
	if h := n.current(); h != nil {
		h.Update(fn)
	}
}

// Show is on the UI thread.
func (n *nativeSet) Show(c *ui.Context, card app.NativeCard, w, h, radius float32, frozen bool, over func()) bool {
	host := n.current()
	if host == nil {
		return false
	}
	if host != n.on {
		// Another window: the old one's web views closed with it, or are about to.
		n.rehost(host)
	}
	p := n.pages[card.ID]
	if p != nil && p.view != nil && p.view.Gone() {
		n.drop(p)
		p = nil
	}
	if p == nil {
		p = &nativePage{card: card.ID, synced: map[string]string{}}
		n.pages[card.ID] = p
	}
	p.setCookies(card.Cookies)
	p.setReach(card.Reach)
	p.sealed.Store(card.Sealed)
	p.away = card.Away
	p.follow, p.shownAt = card.Navigated, time.Now()
	if p.view == nil {
		if !p.making {
			p.making, p.want, p.asked, p.host = true, card.URL, card.URL, host
			n.keepAtMost(n.keep)
			go n.make(p, host, card.URL, card.HTML)
		}
		// Its view is being made: the card's last picture of it, else the app's loading sheet (never the cast).
		return n.drawStill(c, card.ID, w, h, radius, over)
	}
	if card.URL != p.asked {
		// The card went elsewhere (the agent, the address bar, a tab): its
		// Chrome's logins first, then the page. A view that is not at the
		// card's address by its own steps (a sign-in's one-time return) stays.
		elsewhere := card.URL != p.want
		p.asked = card.URL
		if elsewhere {
			p.want, p.failed = card.URL, ""
			go n.load(p, p.loads.Add(1), card.URL, card.HTML)
		}
		n.syncHeld(p)
	}
	if n.frozenOut(p, frozen) {
		return n.drawStill(c, card.ID, w, h, radius, over)
	}
	// Loaded or loading: the web view itself, which paints the page as it comes.
	p.view.Element(c).Size(w, h).Radius(radius).Children(over)
	if !p.placed && w > 0 && h > 0 {
		// Laid out at last: the page has a size, hidden or not, from now on.
		p.placed = true
		n.syncHeld(p)
	}
	return true
}

// Shows is whether this device's web view shows url (app.NativeShows).
func (n *nativeSet) Shows(url string) bool { return cardShows(url) }

// OptIn is app.NativeOptIn: on a phone a card opens in the web view only when
// the person asks; the Mac's page (the cast) is the default (cardOptIn).
func (n *nativeSet) OptIn() bool { return cardOptIn }

// LetGo is app.NativeLetGo: the card's web view goes now, its logins handed back first (UI thread).
func (n *nativeSet) LetGo(card string) {
	if p := n.pages[card]; p != nil {
		n.drop(p)
	}
}

// WindowReplaced is main.go telling, on the UI thread, that the desktop's
// window is about to close for a new one (a skin switch): every web view of
// it goes now, its logins read before the window takes it, whether or not a
// card shows. The next sight of a card makes its view in the new window.
func (n *nativeSet) WindowReplaced() {
	for _, p := range n.pages {
		n.drop(p)
	}
	n.on = nil
}

// rehost lets go of every web view made in a window that is no longer the desktop's (UI thread).
func (n *nativeSet) rehost(host nativeHost) {
	for _, p := range n.pages {
		n.drop(p)
	}
	n.on = host
}

// Targets is on the UI thread.
func (n *nativeSet) Targets(card string, labels []string) (map[string]app.NativeRect, float64, float64) {
	p := n.pages[card]
	if p == nil || p.view == nil {
		return nil, 0, 0
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	m := n.asks[card]
	if m == nil {
		m = &nativeMeasure{}
		n.asks[card] = m
	}
	m.view, m.labels, m.askedAt = p.view, slices.Clone(labels), time.Now()
	return m.rects, m.vw, m.vh
}

// make makes the card's web view in host, its session holding the card's
// Chrome's cookies, and loads url. Off the UI thread.
func (n *nativeSet) make(p *nativePage, host nativeHost, url, html string) {
	// The card's Chrome is asked for its cookies while the view is being made.
	asked := make(chan []source.CardCookie, 1)
	go func() { asked <- n.cardCookies(p) }()
	began := time.Now()
	view, err := n.newView(p, host)
	if err != nil {
		log.Printf("cookrew: no web view for card %s: %v", p.card, err)
		n.update(func() {
			if n.pages[p.card] == p {
				delete(n.pages, p.card)
			}
		})
		return
	}
	if r, ok := view.(macReacher); ok {
		if mac := p.macLine(); mac != nil {
			r.ReachMac(mac)
		}
	}
	made := time.Now()
	list := <-asked
	n.put(p, view, list)
	log.Printf("cookrew: card %s web view made in %d ms, its %d cookies in after %d ms more", p.card,
		made.Sub(began).Milliseconds(), len(list), time.Since(made).Milliseconds())
	view.Listen(viewHooks{
		ready: func() { n.update(func() { p.ready = true; n.syncHeld(p) }) },
		willGo: func(user bool) bool {
			if p.sealed.Load() {
				return false
			}
			if user {
				n.update(func() { p.userNav = time.Now() })
			}
			return true
		},
		went:   func(to string) { n.update(func() { p.failed = ""; n.navigated(p, to) }) },
		failed: func(reason string) { n.update(func() { p.failed = reason }) },
		loaded: func() { n.saveSoon(p, view) },
		// Its page is gone: the card shows the cast again, and the next sight makes a new one.
		procGone: func() { n.update(func() { n.drop(p) }) },
	})
	if err := loadPage(view, url, html); err != nil {
		log.Printf("cookrew: card %s web view could not load: %v", p.card, err)
		n.update(func() { p.failed = err.Error() })
	}
	n.update(func() {
		// Made in a window that has gone since, or for a card let go meanwhile: never shown.
		if p.dropped || p.host != n.on || n.pages[p.card] != p {
			go n.release(p, view)
			return
		}
		p.view, p.making = view, false
		n.syncHeld(p)
	})
}

// load takes the card's Chrome's logins and loads url (or html) in its web view.
// The view's own go to Chrome first: the daemon then knows which of the two are the person's.
// Loads run off the UI thread: only the latest asked for (its turn) reaches the view.
func (n *nativeSet) load(p *nativePage, turn int64, url, html string) {
	view := p.view
	if view != nil {
		n.pushCookies(p, view)
	}
	n.pull(p, view)
	p.loading.Lock()
	defer p.loading.Unlock()
	if view == nil || p.loads.Load() != turn {
		return
	}
	if err := loadPage(view, url, html); err != nil {
		log.Printf("cookrew: card %s web view could not load: %v", p.card, err)
	}
}

// loadPage loads html as is when given, else url.
func loadPage(view nativeView, url, html string) error {
	if html != "" {
		view.LoadHTML(html, "")
		return nil
	}
	return view.LoadURL(url)
}

// navigated is the page having gone to url (UI thread). Where the person took
// it, the card follows, and its Chrome with it; a redirect or the page's own
// script going elsewhere is the web view's alone.
func (n *nativeSet) navigated(p *nativePage, url string) {
	// A blank page is where a view is between two addresses, never where someone took it.
	if !n.follows || p.dropped || url == p.want || url == "about:blank" || time.Since(p.userNav) > nativeUserNavFor {
		return
	}
	p.want = url
	if onetime.Address(url) {
		// Not the card's: the page it leads to is, as the same step of the person's.
		p.userNav = time.Now()
		return
	}
	p.userNav = time.Time{}
	view := p.view
	if view == nil {
		n.takeCard(p, url)
		return
	}
	// What the person just signed in with goes to Chrome before Chrome is sent
	// to the page that needs it, or the site turns it away to its sign-in page.
	go func() {
		n.pushCookies(p, view)
		n.update(func() { n.takeCard(p, url) })
	}()
}

// takeCard makes url, where p's page is, the card's address (UI thread);
// nothing when the page is on its way elsewhere by now.
func (n *nativeSet) takeCard(p *nativePage, url string) {
	if p.want != url || p.follow == nil || !p.follow(url) {
		return
	}
	p.asked = url
	n.syncHeld(p)
}

// pull puts the card's Chrome's cookies in the view's session (off the UI thread).
func (n *nativeSet) pull(p *nativePage, view nativeView) {
	if view != nil {
		n.put(p, view, n.cardCookies(p))
	}
}

// cardCookies is what the card's Chrome holds now; nil when it cannot be asked.
func (n *nativeSet) cardCookies(p *nativePage) []source.CardCookie {
	cookies := p.cardCookies()
	if cookies == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(n.ctx, 5*time.Second)
	defer cancel()
	list, err := cookies.CardCookies(ctx, p.card)
	if err != nil {
		log.Printf("cookrew: card %s cookies for its web view: %v", p.card, err)
		return nil
	}
	return list
}

// put sets list, the card's Chrome's cookies, in the view's session (off the UI thread).
func (n *nativeSet) put(p *nativePage, view nativeView, list []source.CardCookie) {
	if len(list) == 0 {
		return
	}
	// Set with no lock held: each one runs on the UI thread (MyGo's cookie
	// store), and the UI thread takes p.mu every frame (Show · setCookies).
	// Holding it here froze the app on the Agents stop (0.8.14, owner 12-08:
	// 「agents页面已进入就卡死」).
	set := make(map[string]string, len(list))
	if batch, ok := view.(cookieBatch); ok {
		list = batch.SetCookies(list)
	} else {
		list = slices.DeleteFunc(slices.Clone(list), func(c source.CardCookie) bool { return view.SetCookie(c) != nil })
	}
	for _, c := range list {
		set[cookieKey(c)] = c.Value
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for k, v := range set {
		p.synced[k] = v
	}
}

// saveSoon hands the web view's own new cookies to the card's Chrome, once
// the page has settled (a sign-in sets several over its redirects).
func (n *nativeSet) saveSoon(p *nativePage, view nativeView) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.save != nil {
		p.save.Stop()
	}
	p.save = time.AfterFunc(nativeSaveAfter, func() { n.push(p, view) })
}

// push sends the cookies the web view changed since the last sync, and only
// those: a cookie it holds as Chrome gave it is never sent back over a newer
// one Chrome has since (an agent signing in there).
func (n *nativeSet) push(p *nativePage, view nativeView) {
	cookies := p.cardCookies()
	if view == nil || cookies == nil {
		return
	}
	n.pushCookies(p, view)
	// And its localStorage, where the card's line takes it (a phone's: the Mac's /signin).
	n.pushStorage(p, view)
}

// pushCookies is push's cookies alone.
func (n *nativeSet) pushCookies(p *nativePage, view nativeView) {
	if list, err := view.Cookies(); err == nil {
		n.pushList(p, list)
	}
}

// HandOver is app.NativeHandOver: the card's logins go to its Chrome now.
func (n *nativeSet) HandOver(ctx context.Context, card string) {
	type loaded struct {
		page *nativePage
		view nativeView
	}
	found := make(chan loaded, 1)
	if n.current() == nil {
		return
	}
	n.update(func() {
		p := n.pages[card]
		if p == nil || p.dropped || p.view == nil {
			found <- loaded{}
			return
		}
		found <- loaded{p, p.view}
	})
	select {
	case l := <-found:
		if l.view != nil {
			n.push(l.page, l.view)
		}
	case <-ctx.Done():
	}
}

// pushList sends what of list changed since the last sync.
func (n *nativeSet) pushList(p *nativePage, list []source.CardCookie) {
	cookies := p.cardCookies()
	if cookies == nil {
		return
	}
	p.mu.Lock()
	changed := changedCookies(list, p.synced)
	p.mu.Unlock()
	if len(changed) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(n.ctx, 5*time.Second)
	defer cancel()
	if err := cookies.SaveCardCookies(ctx, p.card, changed); err != nil {
		log.Printf("cookrew: card %s cookies back to its Chrome: %v", p.card, err)
		return
	}
	p.mu.Lock()
	for _, c := range changed {
		p.synced[cookieKey(c)] = c.Value
	}
	p.mu.Unlock()
}

// keepAtMost destroys the web views not shown longest ago, leaving room for one more (UI thread).
func (n *nativeSet) keepAtMost(max int) {
	for len(n.pages) > max {
		var oldest *nativePage
		for _, p := range n.pages {
			if p.view != nil && (oldest == nil || p.shownAt.Before(oldest.shownAt)) {
				oldest = p
			}
		}
		if oldest == nil {
			return
		}
		n.drop(oldest)
	}
}

// drop lets a card's web view go (UI thread): out of the set at once, its
// logins handed back and the view destroyed off the UI thread.
func (n *nativeSet) drop(p *nativePage) {
	p.dropped = true
	n.syncHeld(p)
	if n.pages[p.card] == p {
		delete(n.pages, p.card)
	}
	n.mu.Lock()
	if m := n.asks[p.card]; m != nil && (p.view == nil || m.view == p.view) {
		delete(n.asks, p.card)
	}
	n.mu.Unlock()
	if view := p.view; view != nil {
		p.view = nil
		if _, ok := view.(sharedStore); ok {
			// Its cookies are the app's store's, not the view's: read off the UI thread
			// (a phone's store answers there), then the view goes.
			go n.release(p, view)
			return
		}
		// Read now, while its window is still there; handed back off the UI thread.
		list, err := view.Cookies()
		go func() {
			if err == nil {
				n.pushList(p, list)
			}
			if !view.Gone() {
				view.Destroy()
			}
		}()
	}
}

// release hands back what the view's page set, then destroys it (a view its window took with it is already gone).
func (n *nativeSet) release(p *nativePage, view nativeView) {
	n.push(p, view)
	if !view.Gone() {
		view.Destroy()
	}
}

// measureLoop keeps the rows the cursors sit on measured while their card
// shows: the page scrolls and lays out with no frame of ours.
func (n *nativeSet) measureLoop() {
	tick := time.NewTicker(nativeMeasureTick)
	defer tick.Stop()
	for {
		select {
		case <-n.ctx.Done():
			return
		case <-tick.C:
		}
		n.mu.Lock()
		var due []string
		for card, m := range n.asks {
			if !m.busy && len(m.labels) > 0 && time.Since(m.askedAt) < 4*nativeMeasureTick {
				m.busy = true
				due = append(due, card)
			}
		}
		n.mu.Unlock()
		for _, card := range due {
			go n.measure(card)
		}
	}
}

func (n *nativeSet) measure(card string) {
	n.mu.Lock()
	m := n.asks[card]
	if m == nil {
		n.mu.Unlock()
		return
	}
	view, labels := m.view, m.labels
	n.mu.Unlock()
	var raw any
	err := fmt.Errorf("gone")
	if !view.Gone() {
		ctx, cancel := context.WithTimeout(n.ctx, time.Second)
		raw, err = view.Eval(ctx, measureScript(labels))
		cancel()
	}
	rects, vw, vh := measured(raw)
	n.mu.Lock()
	changed := err == nil && m.view == view && (vw != m.vw || vh != m.vh || !sameRects(rects, m.rects))
	if changed {
		m.rects, m.vw, m.vh = rects, vw, vh
	}
	m.busy = false
	n.mu.Unlock()
	if changed {
		n.update(func() {}) // a frame, to draw the cursors where the rows are now
	}
}

//go:embed native_measure.js
var measureBody string

// measureScript asks the page where each target is (native_measure.js); the
// targets go in as JSON, so nothing in a task can end the string.
func measureScript(targets []string) string {
	want, _ := json.Marshal(targets)
	return "const want = " + string(want) + ";\n" + measureBody
}

// measured reads native_measure.js's answer.
func measured(raw any) (map[string]app.NativeRect, float64, float64) {
	m, _ := raw.(map[string]any)
	vw, _ := m["w"].(float64)
	vh, _ := m["h"].(float64)
	out := map[string]app.NativeRect{}
	rects, _ := m["rects"].(map[string]any)
	for key, v := range rects {
		r, _ := v.([]any)
		if len(r) != 6 {
			continue
		}
		var n [6]float64
		ok := true
		for i := range n {
			if n[i], ok = r[i].(float64); !ok {
				break
			}
		}
		if ok {
			out[key] = app.NativeRect{X: n[0], Y: n[1], W: n[2], H: n[3], PX: n[4], PY: n[5]}
		}
	}
	return out, vw, vh
}

func sameRects(a, b map[string]app.NativeRect) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

func cookieKey(c source.CardCookie) string {
	path := c.Path
	if path == "" {
		path = "/"
	}
	return c.Name + "\x00" + strings.ToLower(c.Domain) + "\x00" + path
}

// changedCookies is the session's cookies whose value is not what both had at the last sync.
func changedCookies(list []source.CardCookie, synced map[string]string) []source.CardCookie {
	var out []source.CardCookie
	for _, c := range list {
		if v, ok := synced[cookieKey(c)]; ok && v == c.Value {
			continue
		}
		out = append(out, c)
	}
	return out
}

// ── MyGo's window and web view ───────────────────────────────────────────

type mygoHost struct{ w *mygo.Window }

func (h mygoHost) Update(fn func()) { h.w.Update(fn) }

func (h mygoHost) NewView(card string) (nativeView, error) {
	name := "cookrew-card-" + card
	session := mygo.NewSession(name)
	// No BackgroundColor: one turns off WebKit's own background (drawsBackground)
	// and paints that color behind the page instead. A page with no background
	// of its own in a dark scheme (a text/plain file in dark mode: white text)
	// then showed white on white. WebKit's own is the page's scheme's canvas.
	view, err := h.w.NewWebView(mygo.WebViewOptions{
		// Anybody's site: it calls none of the app's methods.
		Page: mygo.PageOptions{Session: session, Untrusted: true},
	})
	if err != nil {
		return nil, err
	}
	return &mygoView{view: view, session: session, storeID: mygoStoreID(name)}, nil
}

// NewSealedView is NewView with preload run at the start of every frame (sealedHost).
func (h mygoHost) NewSealedView(card, preload string) (nativeView, error) {
	name := "cookrew-card-" + card
	session := mygo.NewSession(name)
	view, err := h.w.NewWebView(mygo.WebViewOptions{
		Page: mygo.PageOptions{Session: session, Untrusted: true, PreloadScript: preload, PreloadAllFrames: true},
	})
	if err != nil {
		return nil, err
	}
	return &mygoView{view: view, session: session, storeID: mygoStoreID(name)}, nil
}

type mygoView struct {
	view    *mygo.WebView
	session *mygo.Session
	storeID string // its session's data store (mygoStoreID): how the trusted press finds it
	// far serves the loopback pages of the card's machine here, once ReachMac gave
	// the line to it (phone_loopback.go · macPages); until then a loopback page is
	// this machine's own and loads as it is.
	far macPages
}

// ReachMac takes the line to the machine the card is on (macReacher).
func (v *mygoView) ReachMac(mac source.MacLoopback) { v.far.reach(mac) }

func (v *mygoView) Element(c *ui.Context) ui.Element { return ui.WebView(c, v.view) }

// LoadURL loads a web page, or a file of this machine with WebKit's
// loadFileURL, which may read only the file's own folder (its images, its CSS).
func (v *mygoView) LoadURL(raw string) error {
	if path, ok := localFile(raw); ok {
		return v.view.Page().LoadFile(path)
	}
	if v.far.reached() {
		// A page of another machine's loopback: served here over the line to it,
		// this view's own session holding the key to that server.
		at, err := v.far.local(raw, func(_ string, key source.CardCookie) error { return v.SetCookie(key) })
		if err != nil {
			return err
		}
		raw = at
	}
	return v.view.Page().LoadURL(raw)
}

func (v *mygoView) LoadHTML(html, base string) { v.view.Page().LoadHTML(html, base) }

// localFile is the path a file:// URL of this machine names, unescaped.
func localFile(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "file" || u.Host != "" && u.Host != "localhost" || !strings.HasPrefix(u.Path, "/") || u.Path == "/" {
		return "", false
	}
	return u.Path, true
}
func (v *mygoView) Eval(ctx context.Context, js string) (any, error) {
	return v.view.Page().EvalContext(ctx, js)
}
func (v *mygoView) SetCookie(c source.CardCookie) error {
	return v.session.Cookies.Set(toMygoCookie(c))
}

// SetCookies sets the cookies several at once (cookieBatch) and answers those it set.
func (v *mygoView) SetCookies(list []source.CardCookie) []source.CardCookie {
	return setTogether(list, nativeCookieSets, v.SetCookie)
}

// setTogether sets each of list with set, at most together at once, and
// answers those set, in list's order.
func setTogether(list []source.CardCookie, together int, set func(source.CardCookie) error) []source.CardCookie {
	ok := make([]bool, len(list))
	room := make(chan struct{}, max(together, 1))
	var wg sync.WaitGroup
	for i, c := range list {
		wg.Add(1)
		room <- struct{}{}
		go func() {
			defer wg.Done()
			ok[i] = set(c) == nil
			<-room
		}()
	}
	wg.Wait()
	out := make([]source.CardCookie, 0, len(list))
	for i, c := range list {
		if ok[i] {
			out = append(out, c)
		}
	}
	return out
}

func (v *mygoView) Cookies() ([]source.CardCookie, error) {
	list, err := v.session.Cookies.List(mygo.CookieFilter{})
	out := make([]source.CardCookie, 0, len(list))
	for _, c := range list {
		out = append(out, fromMygoCookie(c))
	}
	return out, err
}

// Destroy lets the view go, and its servers of another machine's loopback with it.
func (v *mygoView) Destroy() {
	v.far.stop()
	v.view.Destroy()
}
func (v *mygoView) Gone() bool { return v.view.IsDestroyed() }
func (v *mygoView) Listen(h viewHooks) {
	// A page served here from its machine's loopback is said by that machine's address.
	if went := h.went; went != nil {
		h.went = func(to string) { went(v.far.remote(to)) }
	}
	v.listen(h)
}

// listen hears the page, each address as the view itself has it.
func (v *mygoView) listen(h viewHooks) {
	page := v.view.Page()
	page.OnDOMReady(h.ready)
	page.OnWillNavigate(func(e *mygo.NavigateEvent) {
		if !h.willGo(e.UserInitiated) {
			e.PreventDefault()
		}
	})
	page.OnDidNavigate(h.went)
	page.OnDidFinishLoad(h.loaded)
	page.OnRenderProcessGone(func(string) { h.procGone() })
	page.OnDidFailLoad(func(e *mygo.LoadError) {
		// A navigation cut short by the next one (NSURLErrorCancelled) is no failure.
		if h.failed != nil && e != nil && e.Code != -999 {
			h.failed(e.Description)
		}
	})
}

// toMygoCookie is a card cookie as the web view's session takes it.
func toMygoCookie(c source.CardCookie) mygo.Cookie {
	out := mygo.Cookie{Name: c.Name, Value: c.Value, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly,
		SameSite: mygo.CookieSameSite(strings.ToLower(c.SameSite))}
	if c.Expires > 0 {
		out.Expires = time.Unix(int64(c.Expires), 0)
	}
	return out
}

// fromMygoCookie is a session's cookie as the card's Chrome takes it.
func fromMygoCookie(c mygo.Cookie) source.CardCookie {
	out := source.CardCookie{Name: c.Name, Value: c.Value, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly}
	if out.Path == "" {
		out.Path = "/"
	}
	switch c.SameSite {
	case mygo.CookieSameSiteStrict:
		out.SameSite = "Strict"
	case mygo.CookieSameSiteLax:
		out.SameSite = "Lax"
	case mygo.CookieSameSiteNone:
		out.SameSite = "None"
	}
	if !c.Expires.IsZero() {
		out.Expires = float64(c.Expires.Unix())
	}
	return out
}
