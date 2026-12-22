//go:build !(darwin && !ios && cgo)

// Package webclick presses a point of one of this app's own web views with a
// real input event (webclick_darwin.go). Elsewhere it is not done yet
// (WebView2's CDP, a GdkEvent): nothing is pressed, and the caller clicks
// through the page instead.
package webclick

import "errors"

// ErrUnsupported: no trusted press on this platform yet.
var ErrUnsupported = errors.New("webclick: not on this platform yet")

// Press presses nothing here: placed is false, so the page script clicks.
func Press(storeID string, x, y float64) (placed bool, err error) { return false, nil }

// Seen cannot be asked here.
func Seen(storeID string) (seen, known bool) { return false, false }
