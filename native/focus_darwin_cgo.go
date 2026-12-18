//go:build darwin && !ios && cgo

package main

/*
#cgo LDFLAGS: -framework ApplicationServices
#include <ApplicationServices/ApplicationServices.h>

typedef struct {
	int ok;
	char role[64];
	char subrole[64];
	int hasRect;
	double x, y, w, h;
} focus_t;

static void focus_str(AXUIElementRef el, CFStringRef attr, char *out, int n) {
	CFTypeRef v = NULL;
	out[0] = 0;
	if (AXUIElementCopyAttributeValue(el, attr, &v) != kAXErrorSuccess || !v) return;
	if (CFGetTypeID(v) == CFStringGetTypeID()) CFStringGetCString((CFStringRef)v, out, n, kCFStringEncodingUTF8);
	CFRelease(v);
}

// focus_read is the system-wide focused element: its role, subrole and frame.
// Each ask waits at most a quarter second, so an app that hangs cannot hold
// the phone's tap up.
static focus_t focus_read(void) {
	focus_t f = {0};
	AXUIElementRef sys = AXUIElementCreateSystemWide();
	if (!sys) return f;
	AXUIElementSetMessagingTimeout(sys, 0.25);
	CFTypeRef el = NULL;
	if (AXUIElementCopyAttributeValue(sys, kAXFocusedUIElementAttribute, &el) != kAXErrorSuccess || !el) {
		CFRelease(sys);
		return f;
	}
	AXUIElementRef e = (AXUIElementRef)el;
	AXUIElementSetMessagingTimeout(e, 0.25);
	f.ok = 1;
	focus_str(e, kAXRoleAttribute, f.role, sizeof f.role);
	focus_str(e, kAXSubroleAttribute, f.subrole, sizeof f.subrole);
	CFTypeRef pos = NULL, size = NULL;
	CGPoint p;
	CGSize s;
	if (AXUIElementCopyAttributeValue(e, kAXPositionAttribute, &pos) == kAXErrorSuccess && pos &&
	    AXUIElementCopyAttributeValue(e, kAXSizeAttribute, &size) == kAXErrorSuccess && size &&
	    AXValueGetValue((AXValueRef)pos, kAXValueCGPointType, &p) && AXValueGetValue((AXValueRef)size, kAXValueCGSizeType, &s)) {
		f.hasRect = 1;
		f.x = p.x; f.y = p.y; f.w = s.width; f.h = s.height;
	}
	if (pos) CFRelease(pos);
	if (size) CFRelease(size);
	CFRelease(el);
	CFRelease(sys);
	return f;
}
*/
import "C"

import (
	"errors"

	"github.com/cookrew/cookrew-app/native/core/shell"
)

// KeyFocus is what has this Mac's keyboard focus (core/shell · Focuser), read
// through the Accessibility grant remote control already holds; without it
// the system answers nothing, and so does this.
func (n *nShell) KeyFocus() (shell.FocusedElement, error) {
	if !accessibilityTrusted() {
		return shell.FocusedElement{}, errors.New("no Accessibility grant: the focus cannot be read")
	}
	f := C.focus_read()
	if f.ok == 0 {
		return shell.FocusedElement{}, nil
	}
	return shell.FocusedElement{
		Role:    C.GoString(&f.role[0]),
		Subrole: C.GoString(&f.subrole[0]),
		X:       float64(f.x), Y: float64(f.y), W: float64(f.w), H: float64(f.h),
		HasRect: f.hasRect != 0,
	}, nil
}
