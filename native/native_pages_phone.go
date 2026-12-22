//go:build android || ios

package main

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strconv"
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

// loopPort is a loopback page's port when the Mac may forward it (a user port); else 0.
func loopPort(u *url.URL) int {
	p, err := strconv.Atoi(u.Port())
	if err != nil || p < 1024 || p > 65535 {
		return 0
	}
	return p
}

// loopbackHost: 127.0.0.1, ::1, localhost and *.localhost, which on a phone are the phone.
func loopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(host, "."))
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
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
type phoneView struct {
	*mygoView
	mu    sync.Mutex
	at    string             // the address it loaded or went to last: whose cookies it hands back
	mac   source.MacLoopback // the card's line to its Mac, for its loopback pages
	loops *loopbacks         // its servers of the Mac's loopback ports; nil until one is asked
}

// ReachMac takes the card's line to its Mac, which carries its loopback pages.
func (v *phoneView) ReachMac(src source.CardCookies) {
	if mac, ok := src.(source.MacLoopback); ok {
		v.mu.Lock()
		v.mac = mac
		v.mu.Unlock()
	}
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
	at, err := v.onPhone(raw)
	if err != nil {
		return err
	}
	v.went(at)
	return v.view.Page().LoadURL(at)
}

// onPhone is where the phone loads raw: itself, or for a page of the Mac's
// loopback the phone's server of that port, its secret cookie set first.
func (v *phoneView) onPhone(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || !loopbackHost(u.Hostname()) {
		return raw, err
	}
	v.mu.Lock()
	if v.loops == nil && v.mac != nil {
		var live liveAsk
		if l, ok := v.mac.(source.MacLoopbackLive); ok {
			live = l.LoopbackLive
		}
		v.loops = newLoopbacks(v.mac.Loopback, live)
	}
	loops := v.loops
	v.mu.Unlock()
	if loops == nil {
		return "", errors.New("no line to this page's Mac")
	}
	served, err := loops.serve(loopPort(u))
	if err != nil {
		return "", err
	}
	u.Host = "127.0.0.1:" + strconv.Itoa(served)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	secret := []webcookies.Cookie{{Name: loopCookie, Value: loops.currentSecret(), Domain: "127.0.0.1", Path: "/", HTTPOnly: true}}
	if n, err := webcookies.Set(ctx, u.String(), secret); err != nil || n != 1 {
		return "", errors.New("the page's key could not be set")
	}
	return u.String(), nil
}

// onMac is the Mac's address of a page the phone serves (its loopback): the
// card follows the Mac's, never the phone's port.
func (v *phoneView) onMac(raw string) string {
	u, err := url.Parse(raw)
	v.mu.Lock()
	loops := v.loops
	v.mu.Unlock()
	if err != nil || loops == nil || u.Hostname() != "127.0.0.1" {
		return raw
	}
	phonePort, _ := strconv.Atoi(u.Port())
	if mac := loops.macPort(phonePort); mac != 0 {
		u.Host = "127.0.0.1:" + strconv.Itoa(mac)
		return u.String()
	}
	return raw
}

func (v *phoneView) Listen(h viewHooks) {
	went := h.went
	h.went = func(to string) {
		v.went(to)
		if went != nil {
			went(v.onMac(to))
		}
	}
	v.mygoView.Listen(h)
}

// Destroy lets the view go, and its servers of the Mac's loopback with it.
func (v *phoneView) Destroy() {
	v.mu.Lock()
	loops := v.loops
	v.mu.Unlock()
	if loops != nil {
		loops.stop()
	}
	v.mygoView.Destroy()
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
