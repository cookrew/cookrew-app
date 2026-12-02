//go:build js && wasm

package app

import "syscall/js"

// CoverInstalledApp is fullscreen.ts · coverInstalledApp on this page (the module ran at boot;
// the wasm starts after DOMContentLoaded, so once is all of it).
func CoverInstalledApp() {
	win := js.Global()
	doc := win.Get("document")
	if !doc.Get("fullscreenElement").IsNull() || win.Get("matchMedia").Type() != js.TypeFunction ||
		!win.Call("matchMedia", "(display-mode: fullscreen)").Get("matches").Bool() {
		return
	}
	meta := doc.Call("querySelector", `meta[name="viewport"]`)
	if meta.IsNull() {
		return
	}
	content := ""
	if v := meta.Call("getAttribute", "content"); v.Type() == js.TypeString {
		content = v.String()
	}
	if next := withCover(content); next != content {
		meta.Call("setAttribute", "content", next)
	}
}
