//go:build linux

package main

// X11 has no Accessibility grant: whether this machine's screen can be driven is
// the daemon's own question on Linux (remote-desk.ts · linuxRefusal: an X display,
// xdotool), asked before anything here. Nothing to withhold, nothing to ask.
func accessibilityTrusted() bool { return true }

// accessibilityAsk raises nothing: there is no system question to raise.
func accessibilityAsk() bool { return true }
