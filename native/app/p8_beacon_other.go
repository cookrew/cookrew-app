//go:build !(js && wasm)

package app

// PageVitals: a desktop window sends no beacon (startPhoneBeacon: remote pages only).
func PageVitals() map[string]any { return nil }
