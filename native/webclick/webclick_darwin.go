//go:build darwin && !ios && cgo

// Package webclick presses a point of one of this app's own WKWebViews with a
// real AppKit mouse event, which the page sees as trusted (isTrusted), unlike
// a click its own script dispatches: React's controlled inputs, web components
// and popper menus that open on a trusted mousedown only all answer it
// (outputs/desktop-artifact-hifi-research.md). No private API and no
// Accessibility grant: the events go straight to our own view, in-process.
package webclick

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include <stdlib.h>

// webclick_find is the web view whose website data store is storeID (MyGo
// keeps a named session in a store of that identifier), under view.
static WKWebView *webclick_find(NSView *view, NSString *storeID) {
	if ([view isKindOfClass:[WKWebView class]]) {
		WKWebView *web = (WKWebView *)view;
		if (@available(macOS 14.0, *)) {
			NSUUID *id = web.configuration.websiteDataStore.identifier;
			if (id != nil && [[id.UUIDString lowercaseString] isEqualToString:storeID]) {
				return web;
			}
		}
	}
	for (NSView *sub in view.subviews) {
		WKWebView *found = webclick_find(sub, storeID);
		if (found != nil) {
			return found;
		}
	}
	return nil;
}

// webclick_seen answers 1 when that web view's page counts as visible, 0 when
// it does not, -1 on an older macOS. It asks what WebKit itself asks for the
// page's visibilityState: in a window on screen, that window not wholly covered
// (another window, the lock screen, a display asleep), no hidden view above it.
static int webclick_seen(const char *store) {
	if (@available(macOS 14.0, *)) {
	} else {
		return -1;
	}
	NSString *storeID = [[NSString stringWithUTF8String:store] lowercaseString];
	__block int seen = 0;
	void (^look)(void) = ^{
		for (NSWindow *window in [NSApp windows]) {
			WKWebView *web = webclick_find(window.contentView, storeID);
			if (web != nil) {
				seen = window.isVisible && (window.occlusionState & NSWindowOcclusionStateVisible) != 0 &&
					!web.isHiddenOrHasHiddenAncestor;
				return;
			}
		}
	};
	if ([NSThread isMainThread]) {
		look();
	} else {
		dispatch_sync(dispatch_get_main_queue(), look);
	}
	return seen;
}

// webclick_press answers 1 when it pressed, 0 when no such view is laid out
// on screen (none, hidden, or the point outside it), -1 on an older macOS.
static int webclick_press(const char *store, double x, double y) {
	if (@available(macOS 14.0, *)) {
	} else {
		return -1;
	}
	NSString *storeID = [[NSString stringWithUTF8String:store] lowercaseString];
	__block int pressed = 0;
	void (^press)(void) = ^{
		WKWebView *web = nil;
		for (NSWindow *window in [NSApp windows]) {
			web = webclick_find(window.contentView, storeID);
			if (web != nil) {
				break;
			}
		}
		if (web == nil || web.window == nil || web.isHiddenOrHasHiddenAncestor) {
			return;
		}
		// CSS pixels to the view's points: its page zoom and magnification.
		CGFloat scale = web.pageZoom * web.magnification;
		NSPoint inView = NSMakePoint(x * scale, y * scale);
		if (!web.isFlipped) {
			inView.y = NSHeight(web.bounds) - inView.y;
		}
		if (!NSPointInRect(inView, web.bounds)) {
			return;
		}
		NSPoint at = [web convertPoint:inView toView:nil];
		NSInteger number = web.window.windowNumber;
		NSTimeInterval now = [[NSProcessInfo processInfo] systemUptime];
		NSEvent *move = [NSEvent mouseEventWithType:NSEventTypeMouseMoved location:at modifierFlags:0
			timestamp:now windowNumber:number context:nil eventNumber:0 clickCount:0 pressure:0];
		NSEvent *down = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:at modifierFlags:0
			timestamp:now windowNumber:number context:nil eventNumber:0 clickCount:1 pressure:1];
		NSEvent *up = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp location:at modifierFlags:0
			timestamp:now + 0.05 windowNumber:number context:nil eventNumber:0 clickCount:1 pressure:0];
		[web mouseMoved:move];
		[web mouseDown:down];
		[web mouseUp:up];
		pressed = 1;
	};
	if ([NSThread isMainThread]) {
		press();
	} else {
		dispatch_sync(dispatch_get_main_queue(), press);
	}
	return pressed;
}
*/
import "C"

import (
	"errors"
	"unsafe"
)

// ErrUnsupported: this Mac's WebKit cannot name a web view's data store (before macOS 14).
var ErrUnsupported = errors.New("webclick: needs macOS 14 or later")

// Seen is whether the page of the web view whose data store is storeID is
// visible to WebKit; known is false where that cannot be asked (before macOS
// 14). Not on the main thread: it waits for it.
func Seen(storeID string) (seen, known bool) {
	cs := C.CString(storeID)
	defer C.free(unsafe.Pointer(cs))
	answer := C.webclick_seen(cs)
	return answer == 1, answer >= 0
}

// Press clicks x,y (the page's viewport, CSS pixels) in the web view whose
// data store is storeID. placed is false when that view is not laid out on
// screen: nothing was pressed, and the caller clicks through the page instead.
// Not on the main thread: it waits for it.
func Press(storeID string, x, y float64) (placed bool, err error) {
	cs := C.CString(storeID)
	defer C.free(unsafe.Pointer(cs))
	switch C.webclick_press(cs, C.double(x), C.double(y)) {
	case 1:
		return true, nil
	case -1:
		return false, ErrUnsupported
	}
	return false, nil
}
