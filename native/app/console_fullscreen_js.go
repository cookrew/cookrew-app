//go:build js && wasm

package app

import "syscall/js"

// pageFullscreen is fullscreen.ts on this page: offered where the browser can
// (canFullscreen) and the page is not an installed app already full screen
// (installedFullscreen); the press runs within the person's own gesture.
type pageFullscreen struct{}

func consolePageFullscreen() PageFullscreen { return pageFullscreen{} }

func (pageFullscreen) Offered() bool {
	win := js.Global()
	doc := win.Get("document")
	can := doc.Get("fullscreenEnabled").Truthy() && doc.Get("documentElement").Get("requestFullscreen").Type() == js.TypeFunction
	if !can {
		return false
	}
	installed := doc.Get("fullscreenElement").IsNull() && win.Get("matchMedia").Type() == js.TypeFunction &&
		win.Call("matchMedia", "(display-mode: fullscreen)").Get("matches").Bool()
	return !installed
}

func (pageFullscreen) On() bool {
	el := js.Global().Get("document").Get("fullscreenElement")
	return !el.IsNull() && !el.IsUndefined()
}

func (f pageFullscreen) Toggle() {
	doc := js.Global().Get("document")
	if f.On() {
		if doc.Get("exitFullscreen").Type() == js.TypeFunction {
			swallow(doc.Call("exitFullscreen"))
		}
		return
	}
	if meta := doc.Call("querySelector", `meta[name="viewport"]`); !meta.IsNull() {
		content := ""
		if v := meta.Call("getAttribute", "content"); v.Type() == js.TypeString {
			content = v.String()
		}
		if next := withCover(content); next != content {
			meta.Call("setAttribute", "content", next)
		}
	}
	opts := js.Global().Get("Object").New()
	opts.Set("navigationUI", "hide")
	swallow(doc.Get("documentElement").Call("requestFullscreen", opts))
}

// Watch tells changed whenever the page enters or leaves its own full screen (art_full.go ·
// PageFullWatch), off the browser's own callback.
func (f pageFullscreen) Watch(changed func(on bool)) {
	js.Global().Get("document").Call("addEventListener", "fullscreenchange", js.FuncOf(func(js.Value, []js.Value) any {
		on := f.On()
		go changed(on)
		return nil
	}))
}

// swallow: a refusal leaves the page as it is, and the row says so from the browser's state.
func swallow(p js.Value) {
	if p.Truthy() && p.Get("catch").Type() == js.TypeFunction {
		var f js.Func
		f = js.FuncOf(func(js.Value, []js.Value) any { f.Release(); return nil })
		p.Call("catch", f)
	}
}
