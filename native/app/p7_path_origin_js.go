//go:build js

package app

import "syscall/js"

// p7PageOrigin is path-link.ts · originOf: this page's own origin.
func p7PageOrigin() string {
	loc := js.Global().Get("location")
	if loc.IsUndefined() || loc.IsNull() {
		return ""
	}
	return loc.Get("origin").String()
}
