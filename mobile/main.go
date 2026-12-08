// Command mobile is Cookrew on a phone (owner 2026-12-08: 「直接用mygo打包成ios和apk」),
// built by MyGo into an .ipa and an .apk.
//
// The phone's Cookrew is the console (console.cookrew.dev): it signs in,
// pairs, and reaches the owner's Macs over the sealed relay as it does in a
// browser. This app shows it, and adds the one thing a web page cannot do:
// open a browser card's REAL page, signed in.
//
// The console asks its Mac for the card's address and that one site's
// cookies (GET /api/browser/<card>/signin, the owner's devices only, never on
// the plain relay line), and calls Cards.Open here. The page then loads in a
// native web view of its own session with those cookies set: the phone's own
// engine, user agent, size and network, as if the person opened it on the
// phone (owner 12-08: no layout stream, no H.264 for web pages). Done closes
// it, and the cookies the site holds then go back to the console as the
// event "cookrew-card-closed", which hands them to the Mac's sign-in jar
// (POST /api/browser/<card>/signin): a sign-in made on the phone reaches the
// agents' Chrome and the desktop.
package main

import (
	"context"
	"errors"
	"log"
	"net/url"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

const consoleURL = "https://console.cookrew.dev"

// SiteCookie is one cookie of a card's site, in the Mac's vault shape
// (src/main/card-cookie-shape.ts · VaultCookie): a leading dot on the domain
// is a domain cookie, none a host-only one; expires in seconds since 1970,
// absent for a session cookie.
type SiteCookie struct {
	Name     string  `json:"name"`
	Value    string  `json:"value"`
	Domain   string  `json:"domain"`
	Path     string  `json:"path"`
	Expires  float64 `json:"expires,omitempty"`
	HTTPOnly bool    `json:"httpOnly"`
	Secure   bool    `json:"secure"`
	SameSite string  `json:"sameSite,omitempty"`
}

// ClosedCard is what the console hears when the person closes a card's page.
type ClosedCard struct {
	CardID  string       `json:"cardId"`
	Cookies []SiteCookie `json:"cookies"`
}

// CardClosed tells the console a card's page closed, with its site's cookies then.
var CardClosed = mygo.NewEvent[ClosedCard]("cookrew-card-closed")

type openCard struct {
	id, host string
	view     *mygo.WebView
	session  *mygo.Session
}

type app struct {
	win     *mygo.Window
	console *mygo.WebView
	mu      sync.Mutex
	card    *openCard
}

// Cards is the console's door to the native page (the only bound service;
// only the console's own origin may call it).
type Cards struct{ a *app }

// Open shows the card's real page at pageURL with the site's cookies, over the console.
func (c *Cards) Open(ctx context.Context, cardID, pageURL string, cookies []SiteCookie) error {
	u, err := url.Parse(pageURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return errors.New("a card opens an http or https page")
	}
	if cardID == "" || len(cardID) > 128 || len(cookies) > 2000 {
		return errors.New("bad card")
	}
	host := strings.ToLower(u.Hostname())
	a := c.a
	a.closeCard(false)
	session := sessionFor(cardID)
	for _, sc := range cookies {
		// Only that site's: a cookie for another domain is not set.
		if !cookieFor(host, sc.Domain) {
			continue
		}
		if err := cookiesOf(session).Set(toCookie(sc)); err != nil {
			log.Printf("cookrew: card %s cookie %s not set: %v", cardID, sc.Name, err)
		}
	}
	view, err := a.win.NewWebView(mygo.WebViewOptions{
		URL:  pageURL,
		Page: mygo.PageOptions{Session: session, Untrusted: true},
	})
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.card = &openCard{id: cardID, host: host, view: view, session: session}
	a.mu.Unlock()
	view.Page().OnDidNavigate(func(string) { a.win.Invalidate() })
	a.win.Invalidate()
	return nil
}

// Close closes the card's page, as Done does.
func (c *Cards) Close() { c.a.closeCard(true) }

// IsNative tells the console it runs in this app.
func (c *Cards) IsNative() bool { return true }

// closeCard destroys the open card's page; told, the console hears its cookies.
func (a *app) closeCard(tell bool) {
	a.mu.Lock()
	card := a.card
	a.card = nil
	a.mu.Unlock()
	if card == nil {
		return
	}
	var cookies []SiteCookie
	if tell {
		list, err := cookiesOf(card.session).List(mygo.CookieFilter{Domain: siteOf(card.host)})
		if err != nil {
			log.Printf("cookrew: card %s cookies not read: %v", card.id, err)
		}
		for _, c := range list {
			cookies = append(cookies, fromCookie(c))
		}
	}
	card.view.Destroy()
	a.win.Invalidate()
	if tell {
		CardClosed.Broadcast(ClosedCard{CardID: card.id, Cookies: cookies})
	}
}

func (a *app) view(c *ui.Context) {
	if a.console == nil {
		return
	}
	top, _, bottom, _ := c.SafeArea()
	a.mu.Lock()
	card := a.card
	a.mu.Unlock()
	t := c.Theme()
	if card == nil {
		ui.Column(c).Fill().Padding(top, 0, 0, 0).Children(func() {
			ui.WebView(c, a.console).Grow(1)
		})
		return
	}
	page := card.view.Page()
	ui.Column(c).Fill().Padding(top, 0, bottom, 0).Children(func() {
		ui.Row(c).Padding(6, 10).Gap(8).AlignItems(ui.Center).Children(func() {
			if ui.Button(c, "‹").Label("Back").Disabled(!page.CanGoBack()).Clicked() {
				page.GoBack()
			}
			ui.Text(c, card.host).TextColor(t.TextMuted).Grow(1)
			if ui.PrimaryButton(c, "Done").Clicked() {
				go a.closeCard(true)
			}
		})
		ui.WebView(c, card.view).Grow(1)
	})
	// The console stays alive under the card's page, kept, not shown.
}

func main() {
	a := &app{}
	mygo.Bind(&Cards{a})
	mygo.App.WhenReady(func() {
		a.win = mygo.NewWindow(mygo.WindowOptions{Title: "Cookrew", Width: 420, Height: 860, Content: ui.View(a.view)})
		console, err := a.win.NewWebView(mygo.WebViewOptions{
			URL:  consoleURL,
			Page: mygo.PageOptions{TrustedOrigins: []string{consoleURL}},
		})
		if err != nil {
			log.Fatal(err)
		}
		a.console = console
		a.win.Invalidate()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// sessionFor is a card's own website data store: its sign-ins apart from the
// console's and other cards'. MyGo 0.10 has no named sessions on Android
// ("android/arm64 is not supported yet", seen on an S24 12-08), where every
// web view shares the app's one cookie store anyway: nil, the default session,
// there. The page is untrusted either way and gets only its own site's cookies.
func sessionFor(cardID string) *mygo.Session {
	if runtime.GOOS == "android" {
		return nil
	}
	return mygo.NewSession("card-" + cardID)
}

// cookiesOf is a session's cookies; the default session's for nil.
func cookiesOf(s *mygo.Session) mygo.CookiesModule {
	if s == nil {
		return mygo.Cookies
	}
	return s.Cookies
}

// cookieFor says whether a cookie of domain goes to host.
func cookieFor(host, domain string) bool {
	d := strings.TrimPrefix(strings.ToLower(domain), ".")
	return d != "" && (host == d || strings.HasSuffix(host, "."+d))
}

// siteOf is the host without a leading "www.", so the filter keeps the site's subdomains' cookies too.
func siteOf(host string) string { return strings.TrimPrefix(host, "www.") }

func toCookie(sc SiteCookie) mygo.Cookie {
	c := mygo.Cookie{Name: sc.Name, Value: sc.Value, Domain: sc.Domain, Path: sc.Path, Secure: sc.Secure, HTTPOnly: sc.HTTPOnly}
	if sc.Expires > 0 {
		c.Expires = time.Unix(int64(sc.Expires), 0)
	}
	switch strings.ToLower(sc.SameSite) {
	case "strict":
		c.SameSite = mygo.CookieSameSiteStrict
	case "none":
		c.SameSite = mygo.CookieSameSiteNone
	case "lax":
		c.SameSite = mygo.CookieSameSiteLax
	}
	return c
}

func fromCookie(c mygo.Cookie) SiteCookie {
	sc := SiteCookie{Name: c.Name, Value: c.Value, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly}
	if sc.Path == "" {
		sc.Path = "/"
	}
	if !c.Expires.IsZero() {
		sc.Expires = float64(c.Expires.Unix())
	}
	switch c.SameSite {
	case mygo.CookieSameSiteStrict:
		sc.SameSite = "Strict"
	case mygo.CookieSameSiteNone:
		sc.SameSite = "None"
	case mygo.CookieSameSiteLax:
		sc.SameSite = "Lax"
	}
	return sc
}
