//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

// ON WINDOWS, "MAY THIS APP DRIVE THE SCREEN" (core/shell · Accessibility,
// $shell:grant accessibility) IS WHETHER IT CAN INJECT INPUT. Windows has no
// Accessibility grant to hold, and no system question to raise for one. Input
// this process sends reaches the user's screen when SendInput is there (every
// Windows has it) and the process runs on the interactive window station
// (WinSta0, the visible one): a service's input, or any other station's,
// reaches nobody's screen.
//
// What can still stop input moment to moment is said where it happens, not
// here (W5, $shell:input): the secure desktop (the lock screen, a UAC prompt)
// as a lock, and a window run as administrator (UIPI) in the gesture's own
// refusal. Every name here starts with ax: package main holds every lane's
// Windows files.

var (
	axUser32                    = syscall.NewLazyDLL("user32.dll")
	axSendInput                 = axUser32.NewProc("SendInput")
	axGetProcessWindowStation   = axUser32.NewProc("GetProcessWindowStation")
	axGetUserObjectInformationW = axUser32.NewProc("GetUserObjectInformationW")
)

const (
	axUOIFlags   = 1      // UOI_FLAGS
	axWSFVisible = 0x0001 // WSF_VISIBLE
)

// axObjectFlags is USEROBJECTFLAGS.
type axObjectFlags struct {
	Inherit, Reserved int32
	Flags             uint32
}

// accessibilityTrusted says whether input this process sends lands on the
// user's screen: SendInput is there, and this process's window station is the
// visible one.
func accessibilityTrusted() bool {
	if axSendInput.Find() != nil {
		return false
	}
	// The process's own station: not to be closed.
	station, _, _ := axGetProcessWindowStation.Call()
	if station == 0 {
		return false
	}
	var flags axObjectFlags
	var needed uint32
	ok, _, _ := axGetUserObjectInformationW.Call(station, axUOIFlags,
		uintptr(unsafe.Pointer(&flags)), unsafe.Sizeof(flags), uintptr(unsafe.Pointer(&needed)))
	return ok != 0 && flags.Flags&axWSFVisible != 0
}

// accessibilityAsk raises nothing (Windows has no question to ask) and
// answers as accessibilityTrusted does.
func accessibilityAsk() bool { return accessibilityTrusted() }
