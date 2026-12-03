package desk

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"

	"golang.org/x/image/draw"
)

// THE TWO THINGS THE APP DOES WITH THE DESK, AS IT DOES THEM: a frame of an
// area for the cast, and one gesture onto a display. The app (native/
// shell_capture_windows.go, shell_input.go) and the tests that stand in for it
// (core/daemon's phone e2e) call these, so what is tested is what runs.

// FrameQuality is a frame's JPEG quality, as the cast has always had it
// (use-source-electron.ts, the Mac's shell_screen.go).
const FrameQuality = 70

// Shot is a picture as the cast takes it: JPEG, and its size.
type Shot struct {
	JPEG []byte
	W, H int
}

// Shoot is a frame of r (physical pixels), fitted to maxSide (its long side).
func Shoot(r Rect, maxSide int) (Shot, error) {
	img, err := Capture(r)
	if err != nil {
		return Shot{}, err
	}
	return Encode(img, maxSide)
}

// Encode is a picture as the cast takes it: fitted to maxSide, as JPEG.
func Encode(img image.Image, maxSide int) (Shot, error) {
	if maxSide <= 0 {
		maxSide = 1280
	}
	scaled := Fit(img, maxSide)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, scaled, &jpeg.Options{Quality: FrameQuality}); err != nil {
		return Shot{}, err
	}
	b := scaled.Bounds()
	return Shot{JPEG: buf.Bytes(), W: b.Dx(), H: b.Dy()}, nil
}

// Fit scales img down so its long side is maxSide (not at all when it is smaller).
func Fit(img image.Image, maxSide int) image.Image {
	b := img.Bounds()
	long := max(b.Dx(), b.Dy())
	if long <= maxSide {
		return img
	}
	w := max(1, b.Dx()*maxSide/long)
	h := max(1, b.Dy()*maxSide/long)
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(dst, dst.Bounds(), img, b, draw.Src, nil)
	return dst
}

// Perform does one gesture on a display (its monitor's id; "" is the
// primary), in the points of the frame the viewer was shown of it.
func Perform(display string, frame Points, g Gesture) error {
	mons, err := Monitors()
	if err != nil {
		return err
	}
	mon, ok := Pick(mons, display)
	if !ok {
		return fmt.Errorf("That display is not connected (this PC has %d)", len(mons))
	}
	events, err := Plan(g, frame, mon)
	if err != nil {
		return err
	}
	return Send(events)
}
