//go:build linux && !android

package main

import (
	"bytes"
	"image/jpeg"
	"os"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/shell"
)

// THE X SCREEN, READ (shell_capture_linux.go): on a display whose root is one
// colour (COOKREW_X11_RED=1: a red `xlogo` filling an Xvfb screen), the picture is
// that colour, fitted to the side asked for; an area off the screen is refused,
// not an X error that ends the app.
func TestGrabX11Screen(t *testing.T) {
	if os.Getenv("DISPLAY") == "" {
		t.Skip("no X display")
	}
	got, err := grab(shell.Rect{X: 0, Y: 0, W: 640, H: 400}, 320)
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(got.jpeg))
	if err != nil {
		t.Fatalf("not a JPEG: %v", err)
	}
	if b := img.Bounds(); b.Dx() != 320 || b.Dy() != 200 || got.w != 320 || got.h != 200 {
		t.Fatalf("size %v (%dx%d), want 320x200", b, got.w, got.h)
	}
	if os.Getenv("COOKREW_X11_RED") == "1" {
		r, g, b, _ := img.At(160, 100).RGBA()
		if r>>8 < 200 || g>>8 > 60 || b>>8 > 60 {
			t.Fatalf("the root is red, the picture is %d,%d,%d", r>>8, g>>8, b>>8)
		}
	}
	if _, err := grab(shell.Rect{X: 100000, Y: 0, W: 10, H: 10}, 10); err == nil {
		t.Fatal("an area off the screen was read")
	}
	if !(&nShell{}).ScreenRecording() {
		t.Fatal("the screen reads, but is said not to")
	}
}
