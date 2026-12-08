//go:build darwin && (ios || !cgo)

package main

// A build without cgo cannot ask the system: denied, as the daemon answered.
func accessibilityTrusted() bool { return false }

// accessibilityAsk has nothing to ask with; the answer is the plain one.
func accessibilityAsk() bool { return false }
