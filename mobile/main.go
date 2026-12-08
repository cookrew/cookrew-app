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
	"fmt"
	"io"
	"log"
	"net"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/cookrew/cookrew-app/mobile/webcookies"
)

const consoleURL = "https://console.cookrew.dev"

// SiteCookie is one cookie of a card's site, in the Mac's vault shape (webcookies.Cookie).
type SiteCookie = webcookies.Cookie

// ClosedCard is what the console hears when the person closes a card's page.
type ClosedCard struct {
	CardID  string       `json:"cardId"`
	Cookies []SiteCookie `json:"cookies"`
}

// CardClosed tells the console a card's page closed, with its site's cookies then.
var CardClosed = mygo.NewEvent[ClosedCard]("cookrew-card-closed")

type openCard struct {
	id, host, url string
	// The phone's own port of the page when it is its Mac's loopback (loopback.go); 0 otherwise.
	phonePort int
	view      *mygo.WebView
}

type app struct {
	win     *mygo.Window
	console *mygo.WebView
	// Where the console comes from: console.cookrew.dev, or its /pair page while a code pairs this phone.
	consoleAt string
	mu        sync.Mutex
	card      *openCard
	// loops serves this Mac's loopback pages on the phone (loopback.go).
	loops *loopbacks
	// tripOut: a provider's sign-in is open in the phone's browser (signin.go).
	tripOut atomic.Bool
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
	// Only that site's: a cookie for another domain is not set. Set before the page loads, in
	// the web views' own store (webcookies: MyGo 0.10 has no cookies on phones).
	mine := make([]SiteCookie, 0, len(cookies))
	for _, sc := range cookies {
		if cookieFor(host, sc.Domain) {
			mine = append(mine, sc)
		}
	}
	// A page on the Mac's loopback (127.0.0.1:<port>) is served on the PHONE's loopback and
	// every request goes to the Mac (loopback.go): the page keeps its origin, its paths and its cookies.
	phonePort := 0
	if host == "127.0.0.1" || host == "localhost" {
		u, _ := url.Parse(pageURL)
		if p, err := strconv.Atoi(u.Port()); err == nil && p >= 1024 && p <= 65535 && a.loops != nil {
			if served, err := a.loops.serve(p); err == nil {
				phonePort = served
				u.Host = fmt.Sprintf("127.0.0.1:%d", served)
				pageURL = u.String()
				// The card's own secret, which only its page holds: the server answers it and no other.
				mine = append(mine, SiteCookie{Name: loopCookie, Value: a.loops.currentSecret(), Domain: "127.0.0.1", Path: "/", HTTPOnly: true})
			} else {
				log.Printf("cookrew: card %s: loopback not served on the phone: %v", cardID, err)
			}
		}
	}
	if set, err := webcookies.Set(ctx, pageURL, mine); err != nil {
		log.Printf("cookrew: card %s: %d of %d cookies set: %v", cardID, set, len(mine), err)
	}
	view, err := a.win.NewWebView(mygo.WebViewOptions{
		URL:  pageURL,
		Page: mygo.PageOptions{Untrusted: true},
	})
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.card = &openCard{id: cardID, host: host, url: pageURL, phonePort: phonePort, view: view}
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
		// What the page holds now, read where it went last (a sign-in may end on another path).
		where := card.url
		if now := card.view.Page().URL(); strings.HasPrefix(now, "https://") || strings.HasPrefix(now, "http://") {
			where = now
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		list, err := webcookies.List(ctx, where)
		cancel()
		if err != nil {
			log.Printf("cookrew: card %s cookies not read: %v", card.id, err)
		}
		cookies = list
	}
	card.view.Destroy()
	if card.phonePort != 0 && a.loops != nil {
		a.loops.stop()
	}
	a.win.Invalidate()
	if tell {
		CardClosed.Broadcast(ClosedCard{CardID: card.id, Cookies: cookies})
	}
}

func (a *app) view(c *ui.Context) {
	log.Printf("cookrew: draw (console=%v)", a.console != nil)
	if a.console == nil {
		a.setup(c)
		return
	}
	// No SafeArea padding here: on a phone MyGo's root already keeps the content inside the
	// bars, the cutout AND the keyboard (ui padInsets). Padding by SafeArea again took the
	// keyboard twice, so a card's page drew zero high while typing (S24, 12-08: 「被键盘挡住了」),
	// and the status bar twice, the empty band over the console.
	a.mu.Lock()
	card := a.card
	a.mu.Unlock()
	t := c.Theme()
	if card == nil {
		ui.Column(c).Fill().Children(func() {
			ui.WebView(c, a.console).Grow(1)
		})
		return
	}
	page := card.view.Page()
	ui.Column(c).Fill().Children(func() {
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
	// A copy of the log on the device: a phone's console is not always reachable from the Mac.
	if dir, err := os.UserConfigDir(); err == nil {
		if err := os.MkdirAll(dir+"/Cookrew", 0o700); err == nil {
			if f, err := os.OpenFile(dir+"/Cookrew/start.log", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
				log.SetOutput(io.MultiWriter(os.Stderr, f))
			}
		}
	}
	log.Printf("cookrew: boot %s/%s", runtime.GOOS, runtime.GOARCH)
	a := &app{}
	a.loops = newLoopbacks(askConsole(func() *mygo.Page {
		if a.console == nil {
			return nil
		}
		return a.console.Page()
	}))
	mygo.Bind(&Cards{a})
	// Back from a provider's sign-in in the phone's browser: by its link, or by the person
	// switching back. Either way the request's page loads again and finishes (signin.go).
	mygo.App.OnOpenURL(func(u string) {
		if isReturn(u) {
			a.tripOut.Store(false)
			a.backFromProvider()
		}
	})
	mygo.App.OnDidBecomeActive(func() {
		if a.tripOut.Swap(false) {
			a.backFromProvider()
		}
	})
	log.Printf("cookrew: main start")
	mygo.App.WhenReady(func() {
		log.Printf("cookrew: ready")
		// The window's own colour is the console's paper, so the inset under a phone's status bar
		// is the page's, not a white strip (seen on the S24, 12-08: 「空的白色带」).
		a.win = mygo.NewWindow(mygo.WindowOptions{Title: "Cookrew", Width: 420, Height: 860, BackgroundColor: "#f4efe4", Content: ui.View(a.view)})
		// The first screen chooses: Sign in, or Pair with a code (setup). The console is made then,
		// never here: a page nothing placed yet draws as a black window (iOS, 12-08).
		a.win.Invalidate()
	})
	/**
	 * A SIGN-IN THAT ASKS ANOTHER APP SOMETHING (owner 12-08: GitHub's 「Enter the digits
	 * 42 in GitHub Mobile」 — the person approved there and the card never moved). While the
	 * app is in the background the page's own polling stops; on return, a card still on a
	 * verification screen is reloaded ONCE, so an approval made in the other app lands.
	 */
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			return
		}
		a.mu.Lock()
		card := a.card
		a.mu.Unlock()
		if card == nil || card.view == nil {
			return
		}
		go func() {
			// A page that is still asking to be verified: the approval happened elsewhere.
			asking, err := mygo.EvalAs[bool](card.view.Page(), `return /two-factor|two factor|verification|verify your identity/i.test(document.body.innerText)`)
			if err == nil && asking {
				card.view.Page().Reload()
			}
		}()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// cookieFor says whether a cookie of domain belongs to host's site: a sign-in hops
// across the site's subdomains (signin.aliyun.com → console.aliyun.com), each with
// host-only cookies the next needs. The Mac filters the same way (card-signin.ts · siteOf).
func cookieFor(host, domain string) bool {
	d := strings.TrimPrefix(strings.ToLower(domain), ".")
	return d != "" && siteOf(d) == siteOf(host)
}

// twoLevel are second-level suffixes a site's name sits under (taobao.com.cn, not com.cn).
var twoLevel = map[string]bool{"com.cn": true, "net.cn": true, "org.cn": true, "gov.cn": true, "edu.cn": true, "com.hk": true, "com.tw": true,
	"co.uk": true, "org.uk": true, "co.jp": true, "ne.jp": true, "or.jp": true, "com.au": true, "net.au": true, "co.kr": true, "com.sg": true,
	"com.br": true, "co.in": true, "co.nz": true, "com.mx": true}

// siteOf is the site a host belongs to: signin.aliyun.com → aliyun.com; an IP is its own.
func siteOf(host string) string {
	h := strings.TrimSuffix(strings.ToLower(host), ".")
	if net.ParseIP(h) != nil || !strings.Contains(h, ".") {
		return h
	}
	labels := strings.Split(h, ".")
	keep := 2
	if len(labels) >= 3 && twoLevel[strings.Join(labels[len(labels)-2:], ".")] {
		keep = 3
	}
	if len(labels) < keep {
		return h
	}
	return strings.Join(labels[len(labels)-keep:], ".")
}

// setup is the first screen, in Cookrew's own ink: paper, ink, the seal's gold — never the
// system's blue button and black page (the owner, 12-08: 「视图不一致」). Sign in with the
// account, or pair with a code a Mac shows (New device → A phone), which needs no password.
func (a *app) setup(c *ui.Context) {
	paper, ink, soft, seal, onSeal, hair := ui.Hex("#f4efe4"), ui.Hex("#1d1a16"), ui.Hex("#5d554a"), ui.Hex("#a8692b"), ui.Hex("#fbf8f1"), ui.Hex("#d8cfbd")
	// The root already sits inside the phone's bars (see view): only the page's own margins here.
	ui.Column(c).Fill().Background(paper).Padding(56, 28, 28, 28).Gap(12).Children(func() {
		ui.Text(c, "Cookrew").FontSize(34).Bold().TextColor(ink)
		ui.Text(c, "Your machines and their agents, from any browser.").FontSize(16).TextColor(soft)
		ui.Row(c).Height(10)
		if ui.Button(c, "Sign in").Background(seal).TextColor(onSeal).Radius(10).Padding(13, 20).Clicked() {
			a.connectConsole(consoleURL)
		}
		ui.Row(c).Height(6)
		ui.Text(c, "No password on this phone? On your Mac, open New device → A phone and type the code it shows here.").FontSize(13).TextColor(soft)
		if ui.Button(c, "Pair with a code").Background(paper).TextColor(ink).Border(1, hair).Radius(10).Padding(12, 20).Clicked() {
			a.connectConsole(consoleURL + "/pair")
		}
	})
}

// connectConsole makes the console webview from url, trusting its origin.
func (a *app) connectConsole(url string) {
	console, err := a.win.NewWebView(mygo.WebViewOptions{URL: url, Page: mygo.PageOptions{TrustedOrigins: []string{consoleURL}, UserAgentSuffix: phoneMark}})
	if err != nil {
		log.Printf("cookrew: the console did not open: %v", err)
		return
	}
	// A provider's sign-in goes to the phone's browser: Google refuses a web view (signin.go).
	console.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
		// The passkey step handed to the phone's browser (handover.go): the page waits and
		// finishes by itself, so the app reloads nothing when it comes back.
		if handOverLink(e.URL) {
			e.PreventDefault()
			if err := mygo.Shell.OpenExternal(e.URL); err != nil {
				log.Printf("cookrew: the phone's browser did not open the passkey step: %v", err)
			}
			return
		}
		if !providerSignIn(e.URL) {
			return
		}
		e.PreventDefault()
		a.tripOut.Store(true)
		if err := mygo.Shell.OpenExternal(e.URL); err != nil {
			a.tripOut.Store(false)
			log.Printf("cookrew: the phone's browser did not open the sign-in: %v", err)
		}
	})
	a.console, a.consoleAt = console, url
	log.Printf("cookrew: console %s", url)
	a.win.Invalidate()
}

// backFromProvider loads the sign-in request's page again, which continues it if the
// provider answered (its stage is "provider") and shows the sign-in again if not.
func (a *app) backFromProvider() {
	if a.console == nil {
		return
	}
	page := a.console.Page()
	next, ok := requestPage(page.URL())
	if !ok {
		return
	}
	if err := page.LoadURL(next); err != nil {
		log.Printf("cookrew: the sign-in did not load again: %v", err)
	}
}
