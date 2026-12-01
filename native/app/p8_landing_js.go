//go:build js && wasm

package app

import (
	"encoding/json"
	"syscall/js"
	"time"
)

// watchLanding is console-wiring.ts's two ways a notification's press reaches
// the page: the worker's message while it is open, and its note in the page's
// caches (taken at boot and each time the page comes back into view).
func (a *ConsoleApp) watchLanding() {
	win := js.Global()
	say := func(r *consoleRoute) {
		if r != nil {
			route := *r
			a.update(func() { a.land(route) })
		}
	}
	if workers := win.Get("navigator").Get("serviceWorker"); workers.Type() == js.TypeObject {
		workers.Call("addEventListener", "message", js.FuncOf(func(_ js.Value, args []js.Value) any {
			if len(args) == 0 {
				return nil
			}
			raw := win.Get("JSON").Call("stringify", args[0].Get("data"))
			if raw.Type() == js.TypeString {
				say(openMessageRoute(json.RawMessage(raw.String())))
			}
			return nil
		}))
	}
	take := func() {
		caches := win.Get("caches")
		if caches.Type() != js.TypeObject {
			return
		}
		go func() {
			cache := m17AwaitValue(caches.Call("open", consolePendingCache))
			if cache.Type() != js.TypeObject {
				return
			}
			hit := m17AwaitValue(cache.Call("match", consolePendingKey))
			if hit.Type() != js.TypeObject {
				return
			}
			text := m17AwaitValue(hit.Call("text"))
			if text.Type() != js.TypeString || !json.Valid([]byte(text.String())) {
				return // the TS reads it with json(), which throws: nothing taken
			}
			m17AwaitValue(cache.Call("delete", consolePendingKey))
			say(pendingRoute(json.RawMessage(text.String()), float64(time.Now().UnixMilli())))
		}()
	}
	take()
	win.Get("document").Call("addEventListener", "visibilitychange", js.FuncOf(func(js.Value, []js.Value) any {
		if win.Get("document").Get("visibilityState").String() == "visible" {
			take()
		}
		return nil
	}))
}
