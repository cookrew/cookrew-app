//go:build !js

package main

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"os/exec"
	"strconv"
	"time"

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

// Frames captures every display, each fitted to maxSide (its long side).
func (n *nShell) Frames(maxSide int) ([]shell.Frame, error) {
	displays := n.Displays()
	out := make([]shell.Frame, 0, len(displays))
	for _, d := range displays {
		shot, err := grab(shell.Rect{X: d.X, Y: d.Y, W: d.W, H: d.H}, maxSide)
		// A display that cannot be read keeps its place with no picture (an empty
		// frame), as Electron's empty thumbnail does: the cast says so and goes on.
		if err != nil {
			out = append(out, shell.Frame{DisplayID: d.ID})
			continue
		}
		out = append(out, shell.Frame{DisplayID: d.ID, JPEG: shot.jpeg, Width: float64(shot.w), Height: float64(shot.h)})
	}
	return out, nil
}

// Rect captures one area of the screen.
func (n *nShell) Rect(r shell.Rect, maxSide int) ([]byte, error) {
	shot, err := grab(r, maxSide)
	if err != nil {
		return nil, err
	}
	return shot.jpeg, nil
}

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

// grab is one capture of an area, in screen points, fitted to maxSide.
// /usr/sbin/screencapture is the system's own: it captures at device pixels,
// needs the grant the app already has, and knows every display's layout.
func grab(r shell.Rect, maxSide int) (shot, error) {
	if r.W < 1 || r.H < 1 {
		return shot{}, fmt.Errorf("no area to capture")
	}
	if maxSide <= 0 {
		maxSide = 1280
	}
	f, err := os.CreateTemp("", "cookrew-shot-*.png")
	if err != nil {
		return shot{}, err
	}
	name := f.Name()
	f.Close()
	defer os.Remove(name)
	// -x: quiet; -R x,y,w,h in points; -t png loses nothing before the one resize.
	ctx, cancel := commandTimeout(5 * time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/sbin/screencapture", "-x", "-t", "png",
		"-R", strconv.Itoa(int(r.X))+","+strconv.Itoa(int(r.Y))+","+strconv.Itoa(int(r.W))+","+strconv.Itoa(int(r.H)), name)
	if out, err := cmd.CombinedOutput(); err != nil {
		return shot{}, fmt.Errorf("screencapture: %v: %s", err, bytes.TrimSpace(out))
	}
	raw, err := os.ReadFile(name)
	if err != nil {
		return shot{}, err
	}
	return toShot(raw, maxSide)
}

// toShot is a captured PNG as the cast takes it: fitted to maxSide, as JPEG.
func toShot(png []byte, maxSide int) (shot, error) {
	img, err := decodePNG(png)
	if err != nil {
		return shot{}, fmt.Errorf("the capture could not be read: %w", err)
	}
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

// ScreenRecording says whether this app may record the screen: one pixel is
// asked for, which the system refuses without the grant. The daemon never
// records, but remote control is offered or refused on the answer.
func (n *nShell) ScreenRecording() bool {
	if _, err := grab(shell.Rect{X: 0, Y: 0, W: 1, H: 1}, 1); err != nil {
		return false
	}
	return true
}
