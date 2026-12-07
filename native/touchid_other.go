//go:build !darwin && !js

package main

import "time"

// Only a Mac has Touch ID: elsewhere (Linux, Windows) it is not offered, and unlock keeps the password.
func touchIDAvailable() bool { return false }

func touchIDPrompt(string, time.Duration) string { return touchIDWords(touchIDUnavailable) }
