//go:build !(js && wasm)

package app

// consolePageFullscreen: no page to make full screen outside a browser (the phone app's
// window is already the whole screen).
func consolePageFullscreen() PageFullscreen { return nil }
