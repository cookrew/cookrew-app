package app

import (
	"image"
	"testing"
)

// The skin picker (skins/SkinSheet.tsx) over the devices stop, wearing ink.
func TestP3ParitySkinSheet(t *testing.T) {
	s := p3Store(t, StopDevices)
	s.showSkinSheet()
	p3Shot(t, "skin-sheet", s, image.Rect(210, 38, 970, 722), 4.5, .06)
}
