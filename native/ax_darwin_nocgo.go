//go:build darwin && !cgo

package main

// A build without cgo cannot ask the system: denied, as the daemon answered.
func accessibilityTrusted() bool { return false }
