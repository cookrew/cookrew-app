//go:build darwin && cgo

package main

/*
#cgo LDFLAGS: -framework ApplicationServices
#include <ApplicationServices/ApplicationServices.h>
*/
import "C"

// accessibilityTrusted is AXIsProcessTrusted: whether THIS app may drive other
// apps' windows (remote control's clicks and keystrokes need it). The grant is
// per code identity, in System Settings › Privacy & Security › Accessibility.
func accessibilityTrusted() bool { return C.AXIsProcessTrusted() != 0 }
