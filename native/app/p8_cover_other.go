//go:build !(js && wasm)

package app

// CoverInstalledApp: a desktop window has no notch to draw under.
func CoverInstalledApp() {}
