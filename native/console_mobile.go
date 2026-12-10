//go:build android || ios

package main

import (
	"context"
	"encoding/json"
	"fmt"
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
	"github.com/cookrew/cookrew-app/native/speech"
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
	kept, pending := mobileKV("kept"), mobileKV("pending")
	router := console.NewMemRouter(startRoute())
	c := console.New(console.Platform{
		Config: phoneConfig(),
		Kept:   kept, Pending: pending,
		// The key is the app's own file, sealed by the system's protection; no passkey here:
		// the ladder offers the device approval and the authenticator, and a passkey is used
		// in the phone's browser (the app hands that address over and comes back).
		Devices: &fileDevices{file: dataFile("device-v2.json")},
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
		AppBack: true,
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
	app.SetCastKeysForTest(castKeysTestEnabled())
	app.SetCastTypeForTest(castTypeTestValue())
	shell := app.NewConsoleApp(c)
	// A Mac's pairing answer names the console it hands the code to; this app is that console.
	shell.ConsoleOrigin = "https://console.cookrew.dev"
	shell.PickToSend = pickPhotos
	// The mic hears on the phone itself (the system's recognizer); its words go as typed ones do.
	shell.PhoneEar = speech.New()
	return shell
}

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

// mobileKV is one of the console's two stores (Kept, Pending) as one JSON file.
func mobileKV(name string) console.KV {
	return &fileKV{file: dataFile(name + ".json")}
}

type fileKV struct {
	mu   sync.Mutex
	file string
	held map[string]string
}

func (k *fileKV) load() map[string]string {
	if k.held != nil {
		return k.held
	}
	k.held = map[string]string{}
	if raw, err := os.ReadFile(k.file); err == nil {
		_ = json.Unmarshal(raw, &k.held)
	}
	return k.held
}

func (k *fileKV) Get(key string) (string, bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	v, ok := k.load()[key]
	return v, ok
}

func (k *fileKV) Set(key, value string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.load()[key] = value
	raw, err := json.Marshal(k.held)
	if err != nil {
		return err
	}
	tmp := k.file + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, k.file)
}

func (k *fileKV) Remove(key string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	delete(k.load(), key)
	raw, err := json.Marshal(k.held)
	if err == nil {
		_ = os.WriteFile(k.file, raw, 0o600)
	}
}

func (k *fileKV) Keys() []string {
	k.mu.Lock()
	defer k.mu.Unlock()
	held := k.load()
	out := make([]string, 0, len(held))
	for key := range held {
		out = append(out, key)
	}
	return out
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

// castKeysTestEnabled lets the cast keyboard appear on a FINE pointer, so a headless
// simulator (a mouse, no touch) can be driven to type into the page. Loopback-only and
// never against cookrew.dev — the same guard as COOKREW_SIGN_IN_AT_START, so nothing set
// on a real phone can turn it on.
func castKeysTestEnabled() bool {
	return os.Getenv("COOKREW_CAST_KEYS") == "1" && phoneConfig().APIOrigin != "https://api.cookrew.dev"
}

// castTypeTestValue is what a test run types into the cast once it holds control,
// under the same loopback-only guard as COOKREW_CAST_KEYS: only when COOKREW_CAST_KEYS=1
// and never against cookrew.dev, so nothing set on a real phone can turn it on.
func castTypeTestValue() string {
	if os.Getenv("COOKREW_CAST_KEYS") != "1" || phoneConfig().APIOrigin == "https://api.cookrew.dev" {
		return ""
	}
	return os.Getenv("COOKREW_CAST_TYPE")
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
