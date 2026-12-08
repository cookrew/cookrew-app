//go:build android || ios

package main

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sync"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo"
)

/**
 * ONE APP, ON A PHONE (owner 12-08: 「monorepo… 目的都是合并代码，退役console，用mygo做
 * 全平台部署原生」). The desktop app on a phone has no local daemon, so its window is
 * the console's own pages — the same Go (native/core/console) and the same native
 * drawing (app/ConsoleApp) the wasm console uses, with the phone's storage, the
 * system browser for what needs one, and the app's URL scheme for what comes back.
 * The console's phone layout is the one its parity tests hold at 390×844.
 */
func consoleShell() *app.ConsoleApp {
	kept, pending := mobileKV("kept"), mobileKV("pending")
	router := console.NewMemRouter(console.ParseRoute("/", ""))
	c := console.New(console.Platform{
		Config: console.Config{
			APIOrigin:  "https://api.cookrew.dev",
			AuthOrigin: "https://auth.cookrew.dev",
		},
		Kept: kept, Pending: pending,
		// The key is the app's own file, sealed by the system's protection; no passkey here:
		// the ladder offers the device approval and the authenticator, and a passkey is used
		// in the phone's browser (the app hands that address over and comes back).
		Devices: &fileDevices{file: dataFile("device-v2.json")},
		// The phone's own user agent, plus the mark the auth page knows (src/shared/oauth.ts ·
		// PHONE_APP_MARK): the request is named 'Console on iPhone' and its answer points back at
		// the app, not at a browser page.
		UserAgent: phoneAgent(),
		Navigate:  func(u string) { _ = mygo.Shell.OpenExternal(u) },
		Router:    router,
		// The code comes back to THIS app (cookrew://console-auth), which holds the verifier:
		// the phone's browser answered the request, and a page there could not spend it.
		AppBack: true,
	})
	mygo.App.OnOpenURL(func(raw string) {
		if back, ok := consoleAuthBack(raw); ok {
			go c.Runtime.Returned(c.Ctx(), back)
		}
	})
	// Back from the phone's browser: the request was answered there, so the session asks
	// again — the console's own routine after a tab comes back (console-session.ts), and
	// the one the wasm page runs on visibilitychange.
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if hasVisibleWindows {
			go c.Session.Fresh(c.Ctx())
		}
	})
	return app.NewConsoleApp(c)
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

// consoleAuthBack reads cookrew://console-auth#code=…&state=… as the console's
// /auth/complete route; anything else is not the way back.
func consoleAuthBack(raw string) (console.Route, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "cookrew" || u.Host != "console-auth" {
		return console.Route{}, false
	}
	fields := u.Fragment
	if fields == "" {
		fields = u.RawQuery
	}
	return console.ParseRoute("/auth/complete", "?"+fields), true
}
