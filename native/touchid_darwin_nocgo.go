//go:build darwin && (ios || !cgo)

package main

import "time"

// A build without cgo has no LocalAuthentication: Touch ID is not offered,
// and unlock keeps the password (the behaviour before the app answered).
func touchIDAvailable() bool { return false }

func touchIDPrompt(string, time.Duration) string { return touchIDWords(touchIDUnavailable) }
