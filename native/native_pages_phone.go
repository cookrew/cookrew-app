//go:build android || ios

package main

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/cookrew/cookrew-app/native/webcookies"
	"github.com/egoist/mygo"
)

// A CARD'S REAL PAGE ON A PHONE (owner 12-08: no layout stream, no H.264 for
// web pages; the port of mobile/main.go · Cards.Open). A card of the Mac in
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

// cardHost is the phone's window: web views in the default store.
func cardHost(w *mygo.Window) nativeHost { return phoneHost{w} }

// cardShows is what a phone's web view can show: a web page of the internet.
// A file of the Mac and the Mac's own loopback stay on the cast.
func cardShows(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" {
		return false
	}
	return !loopbackHost(u.Hostname())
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

func (h phoneHost) NewView(string) (nativeView, error) {
	view, err := h.w.NewWebView(mygo.WebViewOptions{
		// Anybody's site: it calls none of the app's methods.
		Page: mygo.PageOptions{Untrusted: true},
	})
	if err != nil {
		return nil, err
	}
	return &phoneView{mygoView: &mygoView{view: view}}, nil
}

// phoneView is a card's web view on a phone: MyGo's, its cookies the default store's.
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
	v.went(raw)
	return v.view.Page().LoadURL(raw)
}

func (v *phoneView) Listen(h viewHooks) {
	went := h.went
	h.went = func(to string) {
		v.went(to)
		if went != nil {
			went(to)
		}
	}
	v.mygoView.Listen(h)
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
	out := make([]source.CardCookie, len(list))
	for i, c := range list {
		out[i] = source.CardCookie(c)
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
