//go:build !windows || !(amd64 || arm64)

package desk

import (
	"errors"
	"image"
)

// Supported says this build has a desk: not here (a Mac's screen and hand are
// screencapture's and the daemon's osascript helper's).
const Supported = false

// ErrLocked and ErrElevated are Windows' sentences; nothing here says them.
var (
	ErrLocked   = errors.New("desk: locked")
	ErrElevated = errors.New("desk: elevated")
)

// Monitors, Capture, Session and Send have nothing to do here.
func Monitors() ([]Monitor, error)      { return nil, ErrUnsupported }
func Capture(Rect) (*image.RGBA, error) { return nil, ErrUnsupported }
func Session() (State, error)           { return State{}, ErrUnsupported }
func Send([]Event) error                { return ErrUnsupported }
func Cursor() (int, int)                { return 0, 0 }
