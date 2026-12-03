// Package desktest puts up windows of a test's own on a real Windows desktop
// and hears what reaches them: for the tests that picture and drive the desk
// (core/desk), and for the ones that drive it through cookrewd as a phone
// would (core/daemon). It never imports core/desk, so core/desk's own tests
// can use it. The windows are Windows' only (window_windows.go); Live and Keep
// are here for every platform.
package desktest

import (
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

// Near says whether c is want, give or take tol in each channel: a JPEG's
// colours wander a little from what was painted.
func Near(c color.Color, want color.RGBA, tol int) bool {
	got := color.RGBAModel.Convert(c).(color.RGBA)
	off := func(a, b uint8) bool { return int(a)-int(b) > tol || int(b)-int(a) > tol }
	return !off(got.R, want.R) && !off(got.G, want.G) && !off(got.B, want.B)
}

// Live skips a test that moves the real pointer and types unless
// COOKREW_DESK_LIVE=1: such a test runs alone on a desktop (W5's own CI job,
// .github/workflows/native-windows-desk.yml), never beside other tests that
// use the screen, never on somebody's PC under their hands.
func Live(t testing.TB) {
	t.Helper()
	if os.Getenv("COOKREW_DESK_LIVE") != "1" {
		t.Skip("moves the pointer and types: only alone on a desktop, with COOKREW_DESK_LIVE=1")
	}
}

// Keep saves a picture for a person to look at (COOKREW_DESK_SHOTS: the CI
// job's artifacts). Nothing is asserted on it.
func Keep(t testing.TB, name string, img image.Image) {
	t.Helper()
	dir := os.Getenv("COOKREW_DESK_SHOTS")
	if dir == "" || img == nil {
		return
	}
	f, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Logf("the picture %s was not kept: %v", name, err)
		return
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Logf("the picture %s was not kept: %v", name, err)
	}
}
