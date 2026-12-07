//go:build !js

package main

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"strconv"

	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/egoist/mygo"
	"golang.org/x/image/draw"
)

// THE APP'S OWN SCREENS (core/shell · Native): the daemon has no window to
// capture with and no Screen Recording grant of its own, so a cast's frames
// come from here. What the phone shows is captured by the app that already
// holds the grant (screen-device.ts · grabScreenFrames, fed over the link).

// jQuery-free JPEG of what maxSide asks: quality 70, as use-source-electron.ts.
const frameQuality = 70

// Displays is the screens in Electron's terms: points, and the factor each is drawn at.
func (n *nShell) Displays() []shell.Display {
	var out []shell.Display
	n.onWindow(func(*mygo.Window) {
		for _, d := range mygo.Screen.Displays() {
			out = append(out, shell.Display{
				ID: strconv.FormatInt(d.ID, 10),
				X:  float64(d.Bounds.X), Y: float64(d.Bounds.Y),
				W: float64(d.Bounds.Width), H: float64(d.Bounds.Height),
				ScaleFactor: d.ScaleFactor,
				Primary:     d.Primary,
			})
		}
	})
	return out
}

// Frames, Rect and ScreenRecording are each platform's: screencapture's
// (shell_capture_other.go), GDI's on Windows (shell_capture_windows.go).

// Window captures this app's window as PNG: the wall's pictures and the phone's app shot.
func (n *nShell) Window() ([]byte, error) {
	var out []byte
	var err error
	n.onWindow(func(w *mygo.Window) {
		out, err = w.CapturePage()
	})
	return out, err
}

type shot struct {
	jpeg []byte
	w, h int
}

// toShot is a captured PNG as the cast takes it: fitted to maxSide, as JPEG.
func toShot(png []byte, maxSide int) (shot, error) {
	img, err := decodePNG(png)
	if err != nil {
		return shot{}, fmt.Errorf("the capture could not be read: %w", err)
	}
	return shotOf(img, maxSide)
}

// shotOf is a captured picture as the cast takes it: fitted to maxSide, as JPEG.
func shotOf(img image.Image, maxSide int) (shot, error) {
	scaled := fit(img, maxSide)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, scaled, &jpeg.Options{Quality: frameQuality}); err != nil {
		return shot{}, err
	}
	b := scaled.Bounds()
	return shot{jpeg: buf.Bytes(), w: b.Dx(), h: b.Dy()}, nil
}

// fit scales img down so its long side is maxSide (no scaling when it is smaller).
func fit(img image.Image, maxSide int) image.Image {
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

// decodePNG is png.Decode behind a name, for toShot's test.
func decodePNG(b []byte) (image.Image, error) { return png.Decode(bytes.NewReader(b)) }

// Accessibility is AXIsProcessTrusted for this app (ax_darwin_cgo.go): the
// grant remote control's clicks and keystrokes are refused without.
func (n *nShell) Accessibility() bool { return accessibilityTrusted() }

// AccessibilityAsk raises macOS's own question, which lists the app in Settings.
func (n *nShell) AccessibilityAsk() bool { return accessibilityAsk() }
