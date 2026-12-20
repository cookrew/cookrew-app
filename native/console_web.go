//go:build js

package main

import (
	"strings"
	"syscall/js"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/console"
)

// consoleShell is the console's page when this page was built as the console
// (<meta name="cookrew-mode" content="console">, console-config.ts), else nil.
func consoleShell() *app.ConsoleApp {
	cfg := console.ReadConfig(meta)
	if cfg == nil {
		return nil
	}
	win := js.Global()
	loc := win.Get("location")
	// P2 prototype: the query as the page was opened with it. The router below normalises the address
	// (pushState), and the replica stage's switch (?replicaStage=1) has to survive that.
	win.Set("__p2BootSearch", loc.Get("search"))
	history := win.Get("history")
	here := func() console.Route {
		return console.ParseRoute(loc.Get("pathname").String(), loc.Get("search").String())
	}
	router := console.NewMemRouter(here())
	// The address follows the router (console-router.ts · browserHistoryPort); back and forward lead it.
	router.OnGo = func(r console.Route) {
		if r.Path() != loc.Get("pathname").String()+loc.Get("search").String() {
			history.Call("pushState", js.Null(), "", r.Path())
		}
	}
	win.Call("addEventListener", "popstate", js.FuncOf(func(js.Value, []js.Value) any {
		go router.Go(here())
		return nil
	}))
	// A ROOM'S INVITE LINK: its token (fragment, or /invite/<token>) is kept for this tab and the
	// address becomes plain /invite before anything else reads it (console-wiring.ts ·
	// takeInviteToken). Never logged; held by the page, not the address.
	pending := browserStorage("sessionStorage")
	var invite *console.InviteHold
	if here().Kind == "invite" {
		invite = console.NewInviteHold(pending, console.TakeInviteToken(loc.Get("pathname").String(), loc.Get("hash").String(), loc.Get("search").String(), pending))
		history.Call("replaceState", history.Get("state"), "", "/invite")
	} else {
		invite = console.NewInviteHold(pending, console.HeldInviteToken(pending))
	}
	// A pair code handed in the address (/pair#ABCD-EFGH) is the page's own, read
	// before the fragment comes off (handed-code.ts · ConsolePairPage).
	handed := ""
	if loc.Get("pathname").String() == "/pair" {
		handed = loc.Get("hash").String()
	}
	// What rode the fragment is taken off the address at once (handed-code.ts): a machine's
	// connect code, kept for this tab until that machine is entered.
	if loc.Get("hash").String() != "" {
		console.TakeHandedCode(loc.Get("hash").String(), here(), pending)
		history.Call("replaceState", history.Get("state"), "", loc.Get("pathname").String()+loc.Get("search").String())
	}
	kept := browserStorage("localStorage")
	c := console.New(console.Platform{
		Config: *cfg, Kept: kept, Pending: browserStorage("sessionStorage"), Devices: webDevices{},
		UserAgent: win.Get("navigator").Get("userAgent").String(),
		Navigate:  func(u string) { loc.Call("assign", u) },
		Passkey:   webPasskey(), Router: router,
		Direct: console.RTCDirect,
	})
	// Another tab renewed, signed out, or signed in: this one follows (console-session.ts · reread).
	win.Call("addEventListener", "storage", js.FuncOf(func(_ js.Value, a []js.Value) any {
		if len(a) > 0 {
			if key := a[0].Get("key"); key.IsNull() || key.String() == console.SessionKey {
				c.ForgetMinted()
				go c.Session.Reread()
			}
		}
		return nil
	}))
	// A page that slept past its token's end renews on the way back.
	doc := win.Get("document")
	doc.Call("addEventListener", "visibilitychange", js.FuncOf(func(js.Value, []js.Value) any {
		if doc.Get("visibilityState").String() == "visible" {
			go c.Session.Fresh(c.Ctx())
		}
		return nil
	}))
	shell := app.NewConsoleApp(c)
	// /pair is a page of its own (console-main.tsx): the console's runtime does not boot there.
	shell.Pairing = strings.TrimRight(loc.Get("pathname").String(), "/") == "/pair" // console-main.tsx · pairing
	shell.Fragment = handed
	shell.Invite = invite
	// The page's skin (console-main.tsx · applyTheme(storedTheme())), kept as a machine's is taken.
	skin, _ := kept.Get(app.ThemeKey)
	shell.Skin = skin
	shell.KeepSkin = func(id string) { _ = kept.Set(app.ThemeKey, id) }
	// The paperclip is the browser's own file picker (console_pick_js.go), each machine's store's.
	shell.PickToSend = pagePickFiles
	// The page's worker: notifications and the presses on them (register-worker.ts).
	registerConsoleWorker(win)
	return shell
}

// registerConsoleWorker is register-worker.ts: /sw.js at the root, once the page has loaded; a
// host without one refuses, quietly.
func registerConsoleWorker(win js.Value) {
	workers := win.Get("navigator").Get("serviceWorker")
	if workers.Type() != js.TypeObject {
		return
	}
	register := func() {
		opts := js.Global().Get("Object").New()
		opts.Set("scope", "/")
		if p := workers.Call("register", "/sw.js", opts); p.Type() == js.TypeObject {
			p.Call("catch", js.FuncOf(func(js.Value, []js.Value) any { return nil }))
		}
	}
	if win.Get("document").Get("readyState").String() == "complete" {
		register()
		return
	}
	win.Call("addEventListener", "load", js.FuncOf(func(js.Value, []js.Value) any { register(); return nil }))
}
