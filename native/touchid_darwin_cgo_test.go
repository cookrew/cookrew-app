//go:build darwin && !ios && cgo

package main

import "testing"

// Asked of the system for real: it answers and draws nothing (no prompt here).
func TestTouchIDAvailableAnswers(t *testing.T) {
	t.Logf("touch id available on this machine: %v", touchIDAvailable())
}
