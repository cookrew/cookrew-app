//go:build !(js && wasm)

package app

// PageKeptSkin and KeepPageSkin: the desktop's window takes its skin from its own machine at once.
func PageKeptSkin() string   { return "" }
func KeepPageSkin(id string) {}
