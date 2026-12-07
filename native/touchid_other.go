//go:build linux

package main

import "time"

// Linux has no Touch ID: it is not offered, and unlock keeps the password.
func touchIDAvailable() bool { return false }

func touchIDPrompt(string, time.Duration) string { return touchIDWords(touchIDUnavailable) }
