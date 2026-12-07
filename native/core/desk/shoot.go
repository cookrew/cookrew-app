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

// Picture is one display's frame for the cast, or none (a zero Shot): the
// secure desktop has the screen, or the display's monitor is gone.
type Picture struct {
	Display string
	Shot
}

// Pictures is a frame of each display (a monitor's id, as MyGo gives it),
// fitted to maxSide: the cast's pictures of this PC, as the app takes them.
// While the secure desktop has the screen (the lock screen, a UAC prompt) it
// pictures black, so then no display has one; each keeps its place with none,
// as Electron's empty thumbnail does.
func Pictures(displays []string, maxSide int) ([]Picture, error) {
	mons, err := Monitors()
	if err != nil {
		return nil, err
	}
	locked := false
	if st, err := Session(); err == nil {
		locked = st.Locked
	}
	out := make([]Picture, len(displays))
	for i, id := range displays {
		out[i].Display = id
		mon, ok := Pick(mons, id)
		if locked || !ok || id == "" {
			continue
		}
		if shot, err := Shoot(mon.Rect, maxSide); err == nil {
			out[i].Shot = shot
		}
	}
	return out, nil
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
