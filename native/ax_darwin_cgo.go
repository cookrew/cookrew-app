//go:build darwin && !ios && cgo

package main

/*
#cgo LDFLAGS: -framework ApplicationServices
#include <ApplicationServices/ApplicationServices.h>
#include <CoreFoundation/CoreFoundation.h>

// ax_ask is AXIsProcessTrustedWithOptions with the prompt on: macOS shows its
// own "…would like to control this computer" and ADDS THE APP TO THE LIST,
// which is the only way its switch appears there.
static int ax_ask(void) {
	const void *keys[] = { kAXTrustedCheckOptionPrompt };
	const void *values[] = { kCFBooleanTrue };
	CFDictionaryRef options = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	Boolean trusted = AXIsProcessTrustedWithOptions(options);
	CFRelease(options);
	return trusted ? 1 : 0;
}
*/
import "C"

// accessibilityTrusted is AXIsProcessTrusted: whether THIS app may drive other
// apps' windows (remote control's clicks and keystrokes need it). The grant is
// per code identity, in System Settings › Privacy & Security › Accessibility.
func accessibilityTrusted() bool { return C.AXIsProcessTrusted() != 0 }

// accessibilityAsk raises the system's own question (ax_ask above) and answers
// whether it is already granted — the same call Electron's
// isTrustedAccessibilityClient(true) makes.
func accessibilityAsk() bool { return C.ax_ask() != 0 }
