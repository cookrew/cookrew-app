//go:build js

package rtcplane

// LocalNetwork is always "": a page is not told its addresses.
func LocalNetwork() string { return "" }
