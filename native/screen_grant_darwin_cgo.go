//go:build darwin && !ios && cgo

package main

/*
#cgo LDFLAGS: -framework CoreGraphics
#include <CoreGraphics/CoreGraphics.h>
*/
import "C"

// screenGrantRead is CGPreflightScreenCaptureAccess: whether THIS process may
// record the screen, read without asking. A test capture would raise macOS's
// Screen Recording question on a Mac that has never been asked, and the grant
// is read on its own (the remote desk's state, the dock), so a first launch
// would ask before anyone wanted remote control. Asking stays with the person's
// own step ($shell:screen frames, from the Screen Recording guide).
func screenGrantRead() (granted, known bool) {
	return bool(C.CGPreflightScreenCaptureAccess()), true
}
