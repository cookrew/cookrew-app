//go:build darwin && !ios && cgo

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework LocalAuthentication -framework Foundation
#include <stdlib.h>
#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>

// The outcomes touchIDPrompt tells apart (Electron's promptTouchID rejects on
// each, but a cancel is not a wrong finger).
enum { TA_APPROVED = 0, TA_REFUSED = 1, TA_CANCELLED = 2, TA_UNAVAILABLE = 3 };

// ta_can is canPromptTouchID: a sensor, a finger enrolled, and the sensor
// reachable now (a closed lid on a desk display says no).
static int ta_can(void) {
	LAContext *ctx = [[LAContext alloc] init];
	NSError *err = nil;
	BOOL ok = [ctx canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:&err];
	return ok ? 1 : 0;
}

static int ta_outcome(NSError *error) {
	switch (error.code) {
	case LAErrorUserCancel:
	case LAErrorAppCancel:
	case LAErrorSystemCancel:
	case LAErrorUserFallback:
		return TA_CANCELLED;
	case LAErrorBiometryNotAvailable:
	case LAErrorBiometryNotEnrolled:
	case LAErrorBiometryLockout:
	case LAErrorPasscodeNotSet:
		return TA_UNAVAILABLE;
	default:
		return TA_REFUSED;
	}
}

// ta_prompt draws macOS's own Touch ID sheet and waits for its reply on this
// (the ask's) thread. After timeoutSec the sheet is taken back, which replies
// as a cancel: a question nobody answers does not stay on the screen.
static int ta_prompt(const char *reason, long timeoutSec) {
	LAContext *ctx = [[LAContext alloc] init];
	NSError *err = nil;
	if (![ctx canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:&err]) {
		return TA_UNAVAILABLE;
	}
	// The fallback ("Use Password…") is the lock's own password field, not the Mac's.
	ctx.localizedFallbackTitle = @"";
	NSString *why = [NSString stringWithUTF8String:reason];
	if (why == nil || why.length == 0) why = @"confirm it is you";
	__block int outcome = TA_REFUSED;
	dispatch_semaphore_t done = dispatch_semaphore_create(0);
	[ctx evaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics
	    localizedReason:why
	              reply:^(BOOL success, NSError *error) {
		outcome = success ? TA_APPROVED : ta_outcome(error);
		dispatch_semaphore_signal(done);
	}];
	dispatch_time_t until = dispatch_time(DISPATCH_TIME_NOW, (int64_t)timeoutSec * NSEC_PER_SEC);
	if (dispatch_semaphore_wait(done, until) != 0) {
		[ctx invalidate];
		dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
		return TA_CANCELLED;
	}
	return outcome;
}
*/
import "C"

import (
	"time"
	"unsafe"
)

// touchIDAvailable is LAContext.canEvaluatePolicy with biometrics: Electron's
// canPromptTouchID. It belongs to the app's identity, so the app answers it.
func touchIDAvailable() bool { return C.ta_can() != 0 }

// touchIDPrompt asks for a finger (Electron's promptTouchID), blocking the
// calling goroutine — an ask's own, never the thread that draws — until the
// person answers or limit passes.
func touchIDPrompt(reason string, limit time.Duration) string {
	why := C.CString(reason)
	defer C.free(unsafe.Pointer(why))
	secs := int64(limit / time.Second)
	if secs < 1 {
		secs = 1
	}
	return touchIDWords(int(C.ta_prompt(why, C.long(secs))))
}
