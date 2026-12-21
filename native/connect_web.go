//go:build js

package main

import (
	"context"
	"errors"
	"github.com/egoist/mygo"
	"syscall/js"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// The console's data is a machine reached through the registry relay. The
// page names the API origin as the React console does
// (<meta name="cookrew-api">, src/console/console-config.ts); the machine is
// entered from the Devices level (P7). Until then ?machine=<id> enters one.
func connect(ctx context.Context) (source.Source, func(), error) {
	// A machine's own page (its LAN server, mobile-server.ts): the API is this origin.
	if meta("cookrew-machine") == "self" {
		return &source.Remote{API: lanClient()}, nil, nil
	}
	origin := meta("cookrew-api")
	if origin == "" {
		origin = "https://api.cookrew.dev"
	}
	client := api.NewConsole(nil)
	if id := js.Global().Get("URLSearchParams").New(js.Global().Get("location").Get("search")).Call("get", "machine"); id.Truthy() {
		client.Enter(api.Scope{Base: origin + "/api/m/" + id.String()})
	}
	return &source.Remote{API: client}, nil, nil
}

// lanClient is a machine's own page's client: this origin, the workspace the
// server named, and the pairing token the link handed in (kept, then taken off
// the address), sent as a Bearer on every request (remote-api.ts did the same).
func lanClient() *api.Client {
	win := js.Global()
	loc := win.Get("location")
	search, hash := loc.Get("search").String(), loc.Get("hash").String()
	storage := win.Get("localStorage")
	if t := console.LanTokenIn(search, hash); t != "" {
		if storage.Truthy() {
			storage.Call("setItem", console.LanTokenKey, t)
		}
		win.Get("history").Call("replaceState", win.Get("history").Get("state"), "",
			console.WithoutLanToken(loc.Get("pathname").String(), search, hash))
	}
	client := api.NewConsole(func() string {
		if !storage.Truthy() {
			return ""
		}
		if v := storage.Call("getItem", console.LanTokenKey); v.Type() == js.TypeString {
			return v.String()
		}
		return ""
	})
	client.Enter(api.Scope{Base: loc.Get("origin").String(), Slug: console.LanSlug(meta("cookrew-slug"))})
	return client
}

// daemonBridge is none for a page: its machine speaks over the relay, not a link.
var daemonBridge *shell.Bridge

func meta(name string) string {
	el := js.Global().Get("document").Call("querySelector", `meta[name="`+name+`"]`)
	if !el.Truthy() {
		return ""
	}
	return el.Call("getAttribute", "content").String()
}

// prefsDir is the desktop's (connect_desktop.go); a page keeps none on disk.
func prefsDir() (string, error) { return "", errors.New("no folder in a page") }

// sandboxHooks is the desktop's (connect_desktop.go).
func sandboxHooks(func() *mygo.Window, func(string) string) {}

func sandboxPhoneViewport() bool { return false }
