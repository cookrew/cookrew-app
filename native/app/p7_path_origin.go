//go:build !js

package app

// p7PageOrigin is path-link.ts · originOf; a native window has no page origin.
func p7PageOrigin() string { return "" }
