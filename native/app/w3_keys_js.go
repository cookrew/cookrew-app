//go:build js && wasm

package app

import (
	"strings"
	"syscall/js"
)

// defaultKeysGOOS: in a browser the page has the browser's keys, a Mac's (⌘) by
// MyGo's web surface's own rule (internal/web · navigator.platform "Mac…"), so the
// label shown is the key it hears.
func defaultKeysGOOS() string {
	if p := js.Global().Get("navigator").Get("platform"); p.Type() == js.TypeString && strings.HasPrefix(p.String(), "Mac") {
		return "webmac"
	}
	return "web"
}
