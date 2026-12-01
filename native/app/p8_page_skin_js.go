//go:build js && wasm

package app

import "syscall/js"

// PageKeptSkin and KeepPageSkin are the page's cookrew.theme in its localStorage.
func PageKeptSkin() string {
	defer func() { _ = recover() }()
	if v := js.Global().Get("localStorage").Call("getItem", ThemeKey); v.Type() == js.TypeString {
		return v.String()
	}
	return ""
}

func KeepPageSkin(id string) {
	defer func() { _ = recover() }()
	js.Global().Get("localStorage").Call("setItem", ThemeKey, id)
}
