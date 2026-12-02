//go:build darwin

package main

import (
	"bytes"
	"image"
	"image/jpeg"
	"image/png"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/shell"
)

// THE APP'S OWN CAPTURE (shell_screen.go): /usr/sbin/screencapture at device
// pixels, fitted to the long side the daemon asks for, as JPEG the cast path
// takes as it is. Run where this shell may record the screen (COOKREW_NATIVE_E2E).
func TestGrabScreen(t *testing.T) {
	if testing.Short() {
		t.Skip("captures the screen")
	}
	shot, err := grab(shell.Rect{X: 0, Y: 0, W: 640, H: 400}, 320)
	if err != nil {
		t.Skipf("this shell cannot record the screen: %v", err)
	}
	img, err := jpeg.Decode(bytes.NewReader(shot.jpeg))
	if err != nil {
		t.Fatalf("not a JPEG: %v", err)
	}
	if b := img.Bounds(); max(b.Dx(), b.Dy()) != 320 {
		t.Fatalf("long side %d, want 320 (%v)", max(b.Dx(), b.Dy()), b)
	}
	if shot.w != 320 && shot.h != 320 {
		t.Fatalf("size %dx%d does not say 320", shot.w, shot.h)
	}
}

// A captured PNG as the cast takes it: fitted to the long side, JPEG, its size said.
func TestToShot(t *testing.T) {
	src := image.NewRGBA(image.Rect(0, 0, 200, 100))
	for i := range src.Pix {
		src.Pix[i] = uint8(i)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, src); err != nil {
		t.Fatal(err)
	}
	shot, err := toShot(buf.Bytes(), 80)
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(shot.jpeg))
	if err != nil {
		t.Fatalf("not a JPEG: %v", err)
	}
	if b := img.Bounds(); b.Dx() != 80 || b.Dy() != 40 || shot.w != 80 || shot.h != 40 {
		t.Fatalf("shot %dx%d (%v)", shot.w, shot.h, b)
	}
	if _, err := toShot([]byte("not a png"), 100); err == nil {
		t.Fatal("garbage was taken for a picture")
	}
}

// A picture is never enlarged to the cap.
func TestFitKeepsSmall(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 100, 50))
	if got := fit(img, 860); got != image.Image(img) {
		t.Fatal("a small picture was scaled")
	}
	if b := fit(img, 50).Bounds(); b.Dx() != 50 || b.Dy() != 25 {
		t.Fatalf("fit: %v", b)
	}
}

// The accessibility grant is asked through the system (ax_darwin_cgo.go): it
// answers, and does not prompt or crash from a background process.
func TestAccessibilityAnswers(t *testing.T) {
	_ = accessibilityTrusted()
}
