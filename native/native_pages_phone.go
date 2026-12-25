//go:build android || ios

package main

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/cookrew/cookrew-app/native/webcookies"
	"github.com/egoist/mygo"
)

// A CARD'S REAL PAGE ON A PHONE (owner 12-08: no layout stream, no H.264 for
// web pages; the port of the retired shell's Cards.Open). A card of the Mac in
// scope shows in the phone's own web view: its engine, user agent, size and
// network, with that site's cookies from the Mac (source.Remote · CardCookies)
// set first, and what the site holds handed back to the Mac's card and its
// sign-in jar once the page settles and when the view goes.
//
// MyGo has no named sessions on a phone: every web view uses the system's
// default store, and MyGo has no cookies there either, so the webcookies
// plugin reads and writes it. One card's page lives at a time: the store is
// one, and the previous card's sign-in is handed back before the next loads.

// cardKeep: one card's web view at a time on a phone.
const cardKeep = 1

// cardFollows: on a phone the web view IS the card's browser (云窗): the Mac's
// Chrome gets its logins (push), never its steps. Following it loaded the same
// pending sign-in in the Mac's Chrome too, and GitHub dropped the phone's 2FA
// request ("Sign-in request failed" at once; the code form refused).
const cardFollows = false

// cardOptIn: on a phone a card is the Mac's page (the cast) until the person
// asks for this phone's browser on it (owner 12-20 「默认走串流」; app ·
// phone_page_choice.go). A sign-in in the phone's web view reached the Mac's
// card for 4 kinds of site in 7 (native/REMOTE-BROWSER.md); on the cast it is
// the Mac's for every kind.
const cardOptIn = true

// cardFar: a phone's every card is on another machine, the Mac in scope, so its
// loopback pages are always that Mac's (native_pages_desktop.go · macLine).
const cardFar = true

// cardHost is the phone's window: web views in the default store.
func cardHost(w *mygo.Window) nativeHost { return phoneHost{w} }

// cardShows is what a phone's web view can show: a web page of the internet,
// or one of the Mac's loopback (served on the phone: phone_loopback.go). A
// file of the Mac stays on the cast.
func cardShows(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" {
		return false
	}
	if loopbackHost(u.Hostname()) {
		return u.Scheme == "http" && loopPort(u) != 0
	}
	return true
}

type phoneHost struct{ w *mygo.Window }

func (h phoneHost) Update(fn func()) { h.w.Update(fn) }

func (h phoneHost) NewView(card string) (nativeView, error) { return h.NewSeededView(card, "") }

// NewSeededView makes the view with preload run at each document's start: the
// card's page storage (native_seed.go).
func (h phoneHost) NewSeededView(_, preload string) (nativeView, error) {
	view, err := h.w.NewWebView(mygo.WebViewOptions{
		// Anybody's site: it calls none of the app's methods. A dev build's pages
		// can be inspected over USB (chrome://inspect), to see why a site's page
		// stalls on a real phone; a release build's never can.
		Page: mygo.PageOptions{Untrusted: true, DevTools: pageDevTools(mygo.App.Version()), PreloadScript: preload},
	})
	if err != nil {
		return nil, err
	}
	return &phoneView{mygoView: &mygoView{view: view}}, nil
}

// NewSealedView is a view whose every frame runs preload at its start (sealedHost).
func (h phoneHost) NewSealedView(_, preload string) (nativeView, error) {
	view, err := h.w.NewWebView(mygo.WebViewOptions{
		Page: mygo.PageOptions{Untrusted: true, DevTools: pageDevTools(mygo.App.Version()), PreloadScript: preload, PreloadAllFrames: true},
	})
	if err != nil {
		return nil, err
	}
	return &phoneView{mygoView: &mygoView{view: view}}, nil
}

// phoneView is a card's web view on a phone: MyGo's, its cookies the default store's.
// Its Mac's loopback pages are served here (mygoView.far: phone_loopback.go · macPages).
type phoneView struct {
	*mygoView
	mu sync.Mutex
	at string // the address it loaded or went to last: whose cookies it hands back
}

func (v *phoneView) SharedStore() {}

func (v *phoneView) where() string {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.at
}

func (v *phoneView) went(to string) {
	if strings.HasPrefix(to, "https://") || strings.HasPrefix(to, "http://") {
		v.mu.Lock()
		v.at = to
		v.mu.Unlock()
	}
}

func (v *phoneView) LoadURL(raw string) error {
	if !cardShows(raw) {
		return errors.New("this page opens on the Mac only")
	}
	at, err := v.far.local(raw, setPhoneKey)
	if err != nil {
		return err
	}
	v.went(at)
	return v.view.Page().LoadURL(at)
}

// setPhoneKey gives the phone's one cookie store the key to its server of the Mac's loopback.
func setPhoneKey(at string, key source.CardCookie) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if n, err := webcookies.Set(ctx, at, []webcookies.Cookie{webcookies.Cookie(key)}); err != nil || n != 1 {
		return errors.New("cookie not set")
	}
	return nil
}

func (v *phoneView) Listen(h viewHooks) {
	// The view keeps the phone's own address (whose cookies it hands back); the card
	// is told the Mac's, never the phone's port (macPages.remote).
	went := h.went
	h.went = func(to string) {
		v.went(to)
		if went != nil {
			went(v.far.remote(to))
		}
	}
	v.mygoView.listen(h)
}

func (v *phoneView) SetCookie(c source.CardCookie) error {
	if len(v.SetCookies([]source.CardCookie{c})) == 0 {
		return errors.New("cookie not set")
	}
	return nil
}

// SetCookies sets each cookie at its own domain's address, so a host-only
// cookie of another host of the site (signin.example.com while the card is on
// www.example.com) lands on its host, not the page's.
func (v *phoneView) SetCookies(list []source.CardCookie) []source.CardCookie {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var set []source.CardCookie
	for at, group := range cookiesByAddress(list) {
		mine := make([]webcookies.Cookie, len(group))
		for i, c := range group {
			mine[i] = webcookies.Cookie(c)
		}
		if n, err := webcookies.Set(ctx, at, mine); err == nil && n == len(mine) {
			set = append(set, group...)
		}
	}
	return set
}

// Cookies is what the store sends to the page the view is on now.
func (v *phoneView) Cookies() ([]source.CardCookie, error) {
	at := v.where()
	if at == "" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	list, err := webcookies.List(ctx, at)
	out := make([]source.CardCookie, 0, len(list))
	for _, c := range list {
		// The phone's key to its own loopback server is never the Mac's.
		if c.Name != loopCookie {
			out = append(out, source.CardCookie(c))
		}
	}
	return out, err
}

// cookiesByAddress groups cookies by the address of their domain: http for a
// loopback host, https for the rest.
func cookiesByAddress(list []source.CardCookie) map[string][]source.CardCookie {
	out := map[string][]source.CardCookie{}
	for _, c := range list {
		host := strings.TrimPrefix(strings.ToLower(c.Domain), ".")
		if host == "" {
			continue
		}
		scheme := "https"
		if loopbackHost(host) {
			scheme = "http"
		}
		at := scheme + "://" + host + "/"
		out[at] = append(out[at], c)
	}
	return out
}

// pageDevTools is the inspector on for a dev build's version (mobile.yml:
// <package>-dev+<commit>), off for a release's, whatever MyGo's default.
func pageDevTools(version string) mygo.DevTools {
	if strings.Contains(version, "-dev+") {
		return mygo.DevToolsEnabled
	}
	return mygo.DevToolsDisabled
}
