//go:build !js

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// THE SYSTEM'S WEB VIEW FOR A BROWSER CARD (app/native_page.go): one MyGo
// WebView per card, in a session of its own, kept (hidden, its page alive)
// while the card is off screen; at most nativeKeep of them.

const (
	nativeKeep        = 6
	nativeMeasureTick = 150 * time.Millisecond
	nativeSaveAfter   = 1500 * time.Millisecond
	nativeUserNavFor  = 10 * time.Second
)

// nativeEnabled: on a Mac by default (WKWebView, the engine this step was
// checked on); elsewhere only when COOKREW_NATIVE_BROWSER=1. =0 turns it off.
func nativeEnabled() bool {
	switch os.Getenv("COOKREW_NATIVE_BROWSER") {
	case "0":
		return false
	case "1":
		return true
	}
	return runtime.GOOS == "darwin"
}

func nativePages(ctx context.Context, win *mygo.Window) app.NativePages {
	if !nativeEnabled() {
		return nil
	}
	n := &nativeSet{ctx: ctx, win: win, pages: map[string]*nativePage{}, asks: map[string]*nativeMeasure{}}
	go n.measureLoop()
	return n
}

type nativeSet struct {
	ctx   context.Context
	win   *mygo.Window
	pages map[string]*nativePage // UI thread only

	mu   sync.Mutex
	asks map[string]*nativeMeasure // where the rows are, by card (measureLoop)
}

type nativePage struct {
	card    string
	view    *mygo.WebView
	session *mygo.Session
	making  bool
	ready   bool      // its first page's DOM is in: it may show
	want    string    // the card's URL it last loaded or followed
	shownAt time.Time // the last frame that showed it
	cookies source.CardCookies
	follow  func(string)
	userNav time.Time // when the person last started a navigation in it

	mu     sync.Mutex
	synced map[string]string // cookie key → value both engines had at the last sync
	save   *time.Timer
}

type nativeMeasure struct {
	view    *mygo.WebView
	labels  []string
	askedAt time.Time
	busy    bool
	rects   map[string][4]float64
	vw, vh  float64
}

// Show is on the UI thread.
func (n *nativeSet) Show(c *ui.Context, card app.NativeCard, w, h, radius float32, over func()) bool {
	p := n.pages[card.ID]
	if p == nil {
		p = &nativePage{card: card.ID, synced: map[string]string{}}
		n.pages[card.ID] = p
	}
	p.cookies, p.follow, p.shownAt = card.Cookies, card.Navigated, time.Now()
	if p.view == nil {
		if !p.making {
			p.making, p.want = true, card.URL
			n.keepAtMost(nativeKeep)
			go n.make(p, card.URL)
		}
		return false
	}
	if card.URL != p.want {
		// The card went elsewhere (the agent, the address bar, a tab): its
		// Chrome's logins first, then the page.
		p.want = card.URL
		go n.load(p, card.URL)
	}
	if !p.ready {
		return false
	}
	ui.WebView(c, p.view).Size(w, h).Radius(radius).Children(over)
	return true
}

// Targets is on the UI thread.
func (n *nativeSet) Targets(card string, labels []string) (map[string][4]float64, float64, float64) {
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

// make makes the card's web view, its session holding the card's Chrome's cookies, and loads url.
func (n *nativeSet) make(p *nativePage, url string) {
	session := mygo.NewSession("cookrew-card-" + p.card)
	n.pull(p, session)
	view, err := n.win.NewWebView(mygo.WebViewOptions{
		BackgroundColor: "#ffffff",
		// Anybody's site: it calls none of the app's methods.
		Page: mygo.PageOptions{Session: session, Untrusted: true},
	})
	if err != nil {
		log.Printf("cookrew: no web view for card %s: %v", p.card, err)
		n.win.Update(func() { p.making = false; delete(n.pages, p.card) })
		return
	}
	page := view.Page()
	page.OnDOMReady(func() { n.win.Update(func() { p.ready = true }) })
	page.OnWillNavigate(func(e *mygo.NavigateEvent) {
		if e.UserInitiated {
			n.win.Update(func() { p.userNav = time.Now() })
		}
	})
	page.OnDidNavigate(func(to string) { n.win.Update(func() { n.navigated(p, to) }) })
	page.OnDidFinishLoad(func() { n.saveSoon(p) })
	page.OnRenderProcessGone(func(string) {
		// Its page is gone: the card shows the cast again, and the next sight makes a new one.
		n.win.Update(func() { n.drop(p) })
	})
	if err := page.LoadURL(url); err != nil {
		log.Printf("cookrew: card %s web view could not load: %v", p.card, err)
	}
	n.win.Update(func() { p.view, p.session, p.making = view, session, false })
}

// load takes the card's Chrome's logins and loads url in its web view.
func (n *nativeSet) load(p *nativePage, url string) {
	n.pull(p, p.session)
	if err := p.view.Page().LoadURL(url); err != nil {
		log.Printf("cookrew: card %s web view could not load: %v", p.card, err)
	}
}

// navigated is the page having gone to url (UI thread). Where the person took
// it, the card follows, and its Chrome with it; a redirect or the page's own
// script going elsewhere is the web view's alone.
func (n *nativeSet) navigated(p *nativePage, url string) {
	if url == p.want || time.Since(p.userNav) > nativeUserNavFor {
		return
	}
	p.userNav = time.Time{}
	p.want = url
	if p.follow != nil {
		p.follow(url)
	}
}

// pull puts the card's Chrome's cookies in the session (off the UI thread).
func (n *nativeSet) pull(p *nativePage, session *mygo.Session) {
	cookies := p.cookies
	if cookies == nil || session == nil {
		return
	}
	ctx, cancel := context.WithTimeout(n.ctx, 5*time.Second)
	defer cancel()
	list, err := cookies.CardCookies(ctx, p.card)
	if err != nil {
		log.Printf("cookrew: card %s cookies for its web view: %v", p.card, err)
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, c := range list {
		if err := session.Cookies.Set(toMygoCookie(c)); err == nil {
			p.synced[cookieKey(c)] = c.Value
		}
	}
}

// saveSoon hands the web view's own new cookies to the card's Chrome, once
// the page has settled (a sign-in sets several over its redirects).
func (n *nativeSet) saveSoon(p *nativePage) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.save != nil {
		p.save.Stop()
	}
	p.save = time.AfterFunc(nativeSaveAfter, func() { n.push(p) })
}

// push sends the cookies the web view changed since the last sync, and only
// those: a cookie it holds as Chrome gave it is never sent back over a newer
// one Chrome has since (an agent signing in there).
func (n *nativeSet) push(p *nativePage) {
	session, cookies := p.session, p.cookies
	if session == nil || cookies == nil {
		return
	}
	list, err := session.Cookies.List(mygo.CookieFilter{})
	if err != nil {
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

// drop destroys a card's web view, its logins handed back first (UI thread).
func (n *nativeSet) drop(p *nativePage) {
	delete(n.pages, p.card)
	n.mu.Lock()
	delete(n.asks, p.card)
	n.mu.Unlock()
	if view := p.view; view != nil {
		go func() {
			n.push(p)
			view.Destroy()
		}()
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
	ctx, cancel := context.WithTimeout(n.ctx, time.Second)
	defer cancel()
	raw, err := view.Page().EvalContext(ctx, measureScript(labels))
	rects, vw, vh := measured(raw)
	n.mu.Lock()
	changed := err == nil && (vw != m.vw || vh != m.vh || !sameRects(rects, m.rects))
	if err == nil {
		m.rects, m.vw, m.vh = rects, vw, vh
	}
	m.busy = false
	n.mu.Unlock()
	if changed {
		n.win.Update(func() {}) // a frame, to draw the cursors where the rows are now
	}
}

// measureScript finds each target by its data-use-label (the signal's may be
// cut, ending in …) and says its box in the viewport.
func measureScript(labels []string) string {
	want, _ := json.Marshal(labels)
	return fmt.Sprintf(`const want = %s; const out = {};
for (const e of document.querySelectorAll('[data-use-target]')) {
  const l = e.getAttribute('data-use-label') || '';
  for (const w of want) {
    if (out[w]) continue;
    const p = w.endsWith('…') ? w.slice(0, -1) : w;
    if (l === w || (p !== w && l.startsWith(p))) { const r = e.getBoundingClientRect(); out[w] = [r.x, r.y, r.width, r.height] }
  }
}
return { w: innerWidth, h: innerHeight, rects: out }`, want)
}

// measured reads measureScript's answer.
func measured(raw any) (map[string][4]float64, float64, float64) {
	m, _ := raw.(map[string]any)
	vw, _ := m["w"].(float64)
	vh, _ := m["h"].(float64)
	out := map[string][4]float64{}
	rects, _ := m["rects"].(map[string]any)
	for label, v := range rects {
		r, _ := v.([]any)
		if len(r) != 4 {
			continue
		}
		var box [4]float64
		ok := true
		for i := range box {
			box[i], ok = r[i].(float64)
			if !ok {
				break
			}
		}
		if ok {
			out[label] = box
		}
	}
	return out, vw, vh
}

func sameRects(a, b map[string][4]float64) bool {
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

// changedCookies is the session's cookies whose value is not what both had at the last sync.
func changedCookies(list []mygo.Cookie, synced map[string]string) []source.CardCookie {
	var out []source.CardCookie
	for _, c := range list {
		cc := fromMygoCookie(c)
		if v, ok := synced[cookieKey(cc)]; ok && v == cc.Value {
			continue
		}
		out = append(out, cc)
	}
	return out
}
