//go:build !js && !windows && !(darwin && !ios && cgo)

package main

// screenGrantRead has no read that never asks here; ScreenRecording falls back
// to its one-pixel capture (Linux has no question to raise).
func screenGrantRead() (granted, known bool) { return false, false }
