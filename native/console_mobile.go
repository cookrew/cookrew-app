//go:build android || ios

package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
	"github.com/cookrew/cookrew-app/native/speech"
	"github.com/cookrew/cookrew-app/native/webcookies"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/imagepicker"
)

/**
 * ONE APP, ON A PHONE (owner 12-08: 「monorepo… 目的都是合并代码，退役console，用mygo做
 * 全平台部署原生」). The desktop app on a phone has no local daemon, so its window is
 * the console's own pages — the same Go (native/core/console) and the same native
 * drawing (app/ConsoleApp) the wasm console uses, with the phone's storage, the
 * system browser for what needs one, and the app's URL scheme for what comes back.
 * The console's phone layout is the one its parity tests hold at 390×844.
 *
 * The whole sign-in page runs in the phone's browser, so a provider (Google refuses web
 * views) and a passkey work there as in any browser, and their answers come back to that
 * page; the app only collects the session. The retired web view shell's hand-overs (the
 * passkey link, the cookrew-phone://oauth return) were for its web view, and have nothing to do here
 * (tests/auth-signin-ux.test.ts · a provider sign-in runs in the phone browser).
 */
func consoleShell() *app.ConsoleApp {
	// No gesture bar at the bottom edge: a swipe up from it brings it back for a moment.
	mygo.SystemBars.SetNavigationHidden(true)
	stores := phoneStores()
	kept, pending := &fileKV{file: stores["kept.json"]}, &fileKV{file: stores["pending.json"]}
	router := console.NewMemRouter(startRoute())
	c := console.New(console.Platform{
		Config: phoneConfig(),
		Kept:   kept, Pending: pending,
		// The key is a file of the app's own, readable by it alone (phone_stores.go); no passkey here:
		// the ladder offers the device approval and the authenticator, and a passkey is used
		// in the phone's browser (the app hands that address over and comes back).
		Devices: &fileDevices{file: stores["device-v2.json"]},
		// The phone's own user agent, plus the mark the auth page knows (src/shared/oauth.ts ·
		// PHONE_APP_MARK): the request is named 'Console on iPhone' and its answer points back at
		// the app, not at a browser page.
		UserAgent: phoneAgent(),
		Navigate: func(u string) {
			err := mygo.Shell.OpenExternal(u)
			signinTrace("open the browser at %s (err %v)", hostPath(u), err)
		},
		Router: router,
		// The sign-in is COLLECTED by this app (signin-ux 12-08): the phone's browser answers
		// the request and is told to go back; the app, which holds the verifier, takes the session.
		AppBack:   true,
		SignedOut: func() { go forgetPerson() },
		// On the same network as the machine the session leaves the relay (console · direct.go).
		Direct:  console.RTCDirect,
		Network: rtcplane.LocalNetwork,
	})
	traceConsole(c)
	collect := collector(c)
	// Back from the phone's browser, and at start (a sign-in left waiting by the last run):
	// collect it, and renew a session that slept, as a tab does when it comes back.
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		signinTrace("activate (visible windows %v)", hasVisibleWindows)
		if hasVisibleWindows {
			go c.Session.Fresh(c.Ctx())
			go collect()
		}
	})
	go collect()
	signInAtStart(c)
	collectOnATimer(c)
	shell := app.NewConsoleApp(c)
	// A Mac's pairing answer names the console it hands the code to; this app is that console.
	shell.ConsoleOrigin = "https://console.cookrew.dev"
	shell.PickToSend = pickPhotos
	// The mic hears on the phone itself (the system's recognizer); its words go as typed ones do.
	shell.PhoneEar = speech.New()
	// The phone's own notifications (app/phone_notes.go): a tap opens the agent it told of.
	notes := newMobileNotes()
	shell.PhoneNotes = notes
	mygo.App.OnNotificationClick(shell.PhoneNoteClicked)
	// The app's own version and its updates (app/phone_update.go), looked for again on coming back.
	shell.PhoneUpdater = newPhoneUpdater()
	mygo.App.OnDidBecomeActive(shell.PhoneUpdateWake)
	// Out of sight, its live views ask for no pictures (app/cast_sight.go).
	mygo.App.OnDidBecomeActive(func() { app.CastsInSight(true) })
	mygo.App.OnDidResignActive(func() { app.CastsInSight(false) })
	// Back after a while away, the connections to the relay are left for new ones (app/phone_return.go).
	mygo.App.OnDidBecomeActive(shell.PhoneReturned)
	mygo.App.OnDidResignActive(shell.PhoneLeft)
	// Android keeps the app running out of sight (app/phone_live.go); an iPhone does not.
	if live := newPhoneLive(notes); live != nil {
		shell.PhoneLive = live
		mygo.App.OnDidBecomeActive(shell.PhoneFront)
		mygo.App.OnDidResignActive(shell.PhoneAway)
	}
	return shell
}

// mobileNotes is the phone's notification centre through MyGo; in front follows the app's activity.
type mobileNotes struct {
	front atomic.Bool
	mu    sync.Mutex
	shown map[string]*mygo.Notification
}

func newMobileNotes() *mobileNotes {
	n := &mobileNotes{shown: map[string]*mygo.Notification{}}
	n.front.Store(true)
	mygo.App.OnDidBecomeActive(func() { n.front.Store(true) })
	mygo.App.OnDidResignActive(func() { n.front.Store(false) })
	return n
}

func (n *mobileNotes) Show(id, title, body string) error {
	note := mygo.NewNotification(mygo.NotificationOptions{ID: id, Title: title, Body: body})
	if err := note.Show(); err != nil {
		return err
	}
	n.mu.Lock()
	n.shown[id] = note
	n.mu.Unlock()
	return nil
}

func (n *mobileNotes) Close(id string) {
	n.mu.Lock()
	note := n.shown[id]
	delete(n.shown, id)
	n.mu.Unlock()
	if note != nil {
		note.Close()
	}
}

func (n *mobileNotes) InFront() bool { return n.front.Load() }

// dataFile is a file in the app's data folder (created on first use).
func dataFile(name string) string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = os.TempDir()
	}
	dir = filepath.Join(dir, "Cookrew")
	_ = os.MkdirAll(dir, 0o700)
	return filepath.Join(dir, name)
}

// phoneStores is where the console's two stores and this device's key stand (phone_stores.go):
// on Android in the folder no backup takes, moved there by the first start that knows it.
func phoneStores() map[string]string {
	from := filepath.Dir(dataFile("kept.json"))
	if runtime.GOOS != "android" {
		at := map[string]string{}
		for _, name := range phoneStoreFiles {
			at[name] = filepath.Join(from, name)
		}
		return at
	}
	at, said := settlePhoneStores(from, noBackupFolder(filepath.Dir(from)))
	for _, line := range said {
		log.Printf("[cookrew] %s", line)
		signinTrace("%s", line)
	}
	return at
}

// forgetPerson is a sign-out on a phone, past the console's own stores: the sites a card's page was
// signed in to here, and the files fetched from a machine. What could not go is said, in kinds.
func forgetPerson() {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := webcookies.Clear(ctx); errors.Is(err, webcookies.ErrNoClear) {
		signinTrace("signed out: the web views' sites stay (no clear in this build)")
	} else if err != nil {
		signinTrace("signed out: the web views' sites stay: %s", failureKind(err))
	}
	if err := app.ForgetFetched(); err != nil {
		signinTrace("signed out: some fetched files stay: %s", failureKind(err))
	}
}

// fileDevices keeps this device's key in its own file (console/device.go · PrivateJSON).
type fileDevices struct {
	mu   sync.Mutex
	file string
}

func (d *fileDevices) Load() (console.Device, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	raw, err := os.ReadFile(d.file)
	if err != nil {
		return nil, err
	}
	return console.KeyDeviceFromJSON(raw)
}

func (d *fileDevices) Mint(kind, name string) (console.Device, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if raw, err := os.ReadFile(d.file); err == nil {
		if dev, err := console.KeyDeviceFromJSON(raw); err == nil {
			return dev, nil
		}
	}
	dev, err := console.NewKeyDevice(kind, name)
	if err != nil {
		return nil, err
	}
	raw, err := dev.PrivateJSON()
	if err != nil {
		return nil, err
	}
	tmp := d.file + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp, d.file); err != nil {
		return nil, err
	}
	return dev, nil
}

func (d *fileDevices) Clear() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	return os.Remove(d.file)
}

// phoneAgent is this phone's user agent with the app's mark at its end, so the
// auth page names the request after the phone the person is holding.
func phoneAgent() string {
	if runtime.GOOS == "android" {
		return "Mozilla/5.0 (Linux; Android 15; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 CookrewPhone/1"
	}
	return "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 CookrewPhone/1"
}

// collector asks for a collected sign-in every two seconds while the browser is not done,
// for as long as a request lives; one at a time, however often the app comes back.
func collector(c *console.Console) func() {
	var busy atomic.Bool
	return func() {
		if !busy.CompareAndSwap(false, true) {
			return
		}
		defer busy.Store(false)
		for i := range int(console.PendingTTL / (2 * time.Second)) {
			waiting := c.Runtime.Collect(c.Ctx())
			if i == 0 || !waiting {
				view, notice := c.Runtime.State()
				signinTrace("collect #%d: waiting %v, view %s, notice %q", i, waiting, view.Kind, notice)
			}
			if !waiting {
				return
			}
			time.Sleep(2 * time.Second)
		}
	}
}

// phoneConfig is cookrew.dev's hosts. A test run (the simulator, against a registry on
// this computer) may name others in COOKREW_API_ORIGIN and COOKREW_AUTH_ORIGIN — only
// loopback ones, so nothing set on a phone can send its sign-in anywhere else.
func phoneConfig() console.Config {
	live := console.Config{APIOrigin: "https://api.cookrew.dev", AuthOrigin: "https://auth.cookrew.dev"}
	api, auth := loopbackOrigin(os.Getenv("COOKREW_API_ORIGIN")), loopbackOrigin(os.Getenv("COOKREW_AUTH_ORIGIN"))
	if api == "" || auth == "" {
		return live
	}
	return console.Config{APIOrigin: api, AuthOrigin: auth}
}

// loopbackOrigin is raw when it is an origin on this computer (localhost, *.localhost, 127.0.0.1), else "".
func loopbackOrigin(raw string) string {
	origin := console.OriginOf(raw)
	if origin == "" {
		return ""
	}
	u, err := url.Parse(origin)
	if err != nil {
		return ""
	}
	host := u.Hostname()
	if host == "localhost" || host == "127.0.0.1" || strings.HasSuffix(host, ".localhost") {
		return origin
	}
	return ""
}

// startRoute is where the app opens: the devices, or for a test run against a loopback
// registry (the headless simulator, which nothing can tap) the console address in
// COOKREW_START_ROUTE, e.g. /d/<machine>/w/<workspace>?side=items&item=<card>.
func startRoute() console.Route {
	at := os.Getenv("COOKREW_START_ROUTE")
	if at == "" || phoneConfig().APIOrigin == "https://api.cookrew.dev" {
		return console.ParseRoute("/", "")
	}
	path, search, _ := strings.Cut(at, "?")
	return console.ParseRoute(path, search)
}

// signInAtStart is a test run's hand on the Sign in button (the headless simulator has no
// screen to tap): only against a loopback registry, so it never runs on a real phone.
func signInAtStart(c *console.Console) {
	if os.Getenv("COOKREW_SIGN_IN_AT_START") != "1" || phoneConfig().APIOrigin == "https://api.cookrew.dev" {
		return
	}
	go func() {
		for range 60 {
			if view, _ := c.Runtime.State(); view.Kind == "sign-in" {
				c.Runtime.SignIn(c.Ctx())
				return
			}
			time.Sleep(500 * time.Millisecond)
		}
	}()
}

// pickPhotos is the phone's paperclip: the system's photo picker (no permission asked), up to
// ten images, each read from the app's temporary copy and then let go.
func pickPhotos(ctx context.Context) ([]app.PickedFile, error) {
	paths, err := imagepicker.Pick(ctx, imagepicker.Options{Kind: imagepicker.Images, Limit: 10})
	if err != nil {
		return nil, err
	}
	out := make([]app.PickedFile, 0, len(paths))
	for _, p := range paths {
		b, err := os.ReadFile(p)
		_ = os.Remove(p)
		if err != nil {
			return out, err
		}
		out = append(out, app.PickedFile{Name: filepath.Base(p), Data: b})
	}
	return out, nil
}

// THE SIGN-IN'S OWN RECORD (owner 12-09, iPhone: 「目前是登录不上的」, a sign-in the registry
// finished that the app never took). Each step of a sign-in, a line in trace.log in the app's
// data folder, read off a development build with devicectl: the browser opened (its host and
// path, never its query), the app coming back, each collect, and the session's, the gate's and
// the page's changes. No token, code, password or request id is written.
var traceMu sync.Mutex

func signinTrace(format string, args ...any) {
	traceMu.Lock()
	defer traceMu.Unlock()
	f := dataFile("trace.log")
	if st, err := os.Stat(f); err == nil && st.Size() > 256<<10 {
		_ = os.Rename(f, f+".1")
	}
	out, err := os.OpenFile(f, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer out.Close()
	fmt.Fprintf(out, "%s %s\n", time.Now().Format("15:04:05.000"), fmt.Sprintf(format, args...))
}

// hostPath is an address's host and path: what was opened, without what rode in its query.
func hostPath(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "(unreadable)"
	}
	return u.Host + u.Path
}

// traceConsole writes the session's, the gate's and the page's changes, each once as it changes.
func traceConsole(c *console.Console) {
	var last struct{ session, gate, view string }
	note := func(slot *string, now string) {
		traceMu.Lock()
		same := *slot == now
		*slot = now
		traceMu.Unlock()
		if !same {
			signinTrace("%s", now)
		}
	}
	c.Session.Subscribe(func() {
		st := c.Session.Get()
		note(&last.session, fmt.Sprintf("session %s (signed in: %v)", st.Status, st.Username != ""))
	})
	c.Gate.Subscribe(func() {
		g := c.Gate.Get()
		ways := "none"
		if g.Ways != nil {
			ways = fmt.Sprintf("passkey %v, password %v, in browser %v", g.Ways.Passkey, g.Ways.Password, g.Ways.InBrowser)
		}
		note(&last.gate, fmt.Sprintf("gate %s busy %v line %q ways [%s]", g.Status, g.Busy, g.Line, ways))
	})
	c.Runtime.Subscribe(func() {
		view, notice := c.Runtime.State()
		note(&last.view, fmt.Sprintf("view %s notice %q", view.Kind, notice))
	})
	signinTrace("app started")
}

// collectOnATimer asks for the collected sign-in every two seconds for ten minutes under the
// same guarded test switch as signInAtStart (loopback origins only): a headless simulator's
// Safari trip back does not always raise OnActivate, so a sign-in the browser finished sat
// uncollected and the fixture never reached a card (12-10). Never runs against cookrew.dev.
func collectOnATimer(c *console.Console) {
	if os.Getenv("COOKREW_SIGN_IN_AT_START") != "1" || phoneConfig().APIOrigin == "https://api.cookrew.dev" {
		return
	}
	go func() {
		for range 300 {
			if c.Runtime.Collect(c.Ctx()) {
				signinTrace("collect (timer)")
				time.Sleep(2 * time.Second)
				continue
			}
			time.Sleep(2 * time.Second)
		}
	}()
}
