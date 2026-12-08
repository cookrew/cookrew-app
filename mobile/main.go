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
	"log"
	"net"
	urlpkg "net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/cookrew/cookrew-app/mobile/webcookies"
)

// consoleURL is where the console comes from when the person has not named a Mac:
// console.cookrew.dev, signed in with the account.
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
	// A Mac named on the first screen, before the console: its own address (LAN, with the
	// pairing token in it), which needs no account at all. Empty: console.cookrew.dev.
	address string
	// Said under the address when it is not one the app can open.
	addressProblem string
	mu             sync.Mutex
	card           *openCard
	// loops serves this Mac's loopback pages on the phone (loopback.go).
	loops *loopbacks
}

// Cards is the console's door to the native page (the only bound service;
// only the console's own origin may call it).
type Cards struct{ a *app }

// Open shows the card's real page at pageURL with the site's cookies, over the console.
func (c *Cards) Open(ctx context.Context, cardID, pageURL string, cookies []SiteCookie) error {
	u, err := urlpkg.Parse(pageURL)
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
		u, _ := urlpkg.Parse(pageURL)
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
	if a.console == nil {
		a.setup(c)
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

// setup is the first screen: this Mac's address, or nothing for the account's console.
func (a *app) setup(c *ui.Context) {
	t := c.Theme()
	top, _, bottom, _ := c.SafeArea()
	ui.Column(c).Fill().Padding(top+24, 20, bottom+20, 20).Gap(12).Children(func() {
		ui.Text(c, "Cookrew").FontSize(28).Bold()
		ui.Text(c, "Open your Mac's console. Paste its address from Cookrew on the Mac (Devices → this phone, or `cookrew mobile`), including the ?token= part: it pairs this phone with that Mac, with no sign-in.").TextColor(t.TextMuted)
		ui.Text(c, "MAC ADDRESS").FontSize(11).Bold().TextColor(t.TextMuted)
		ui.TextInput(c, &a.address)
		if a.addressProblem != "" {
			ui.Text(c, a.addressProblem).TextColor(t.TextMuted)
		}
		if ui.PrimaryButton(c, "Connect").Clicked() {
			SaveAddress(a.address)
			a.connect(a.address, a.address)
		}
		if ui.Button(c, "Use console.cookrew.dev instead").Clicked() {
			ForgetAddress()
			a.connect("", consoleURL)
		}
	})
}

func main() {
	a := &app{}
	a.loops = newLoopbacks(askConsole(func() *mygo.Page {
		if a.console == nil {
			return nil
		}
		return a.console.Page()
	}))
	mygo.Bind(&Cards{a})
	mygo.App.WhenReady(func() {
		a.win = mygo.NewWindow(mygo.WindowOptions{Title: "Cookrew", Width: 420, Height: 860, Content: ui.View(a.view)})
		a.address = LoadAddress()
		if a.address != "" {
			a.connect(a.address, a.address)
			return
		}
		a.win.Invalidate()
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

// connect makes the console from url, trusting it (the Mac's own page, or console.cookrew.dev)
// to call Go (Cards). Saved under name; a URL the app cannot open says so and keeps the setup screen.
func (a *app) connect(name, url string) {
	origin := url
	if u, err := urlpkg.Parse(url); err == nil && u.Scheme != "" && u.Host != "" {
		origin = u.Scheme + "://" + u.Host
	} else {
		a.addressProblem = "That is not an address: it starts with http:// or https://."
		a.win.Invalidate()
		return
	}
	console, err := a.win.NewWebView(mygo.WebViewOptions{URL: url, Page: mygo.PageOptions{TrustedOrigins: []string{origin}}})
	if err != nil {
		a.addressProblem = "This Mac's page did not open: " + err.Error()
		ForgetAddress()
		a.win.Invalidate()
		return
	}
	a.console = console
	a.win.Invalidate()
}

// addressFile keeps the address the person named, in the app's data folder.
func addressFile() (string, error) {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "mac-address"), nil
}

// LoadAddress is the address saved last, or "".
func LoadAddress() string {
	file, err := addressFile()
	if err != nil {
		return ""
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// SaveAddress keeps url for the next launch.
func SaveAddress(url string) {
	if file, err := addressFile(); err == nil {
		_ = os.MkdirAll(filepath.Dir(file), 0o700)
		_ = os.WriteFile(file, []byte(url), 0o600)
	}
}

// ForgetAddress drops it, so the setup screen shows again.
func ForgetAddress() {
	if file, err := addressFile(); err == nil {
		_ = os.Remove(file)
	}
}
