//go:build !js && !windows && (!linux || android)

package main

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"time"

	"github.com/cookrew/cookrew-app/native/core/shell"
)

// THE SCREENS' PICTURES, AS screencapture TAKES THEM (a Mac). Windows and Linux have their
// own (shell_capture_windows.go, shell_capture_linux.go); the rest of the app's screens are shared
// (shell_screen.go).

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

// ScreenRecording says whether this app may record the screen. On a Mac it is
// read without asking (screen_grant_darwin_cgo.go); elsewhere one pixel is
// asked for, which the system refuses without the grant. The daemon never
// records, but remote control is offered or refused on the answer.
func (n *nShell) ScreenRecording() bool {
	if granted, known := screenGrantRead(); known {
		return granted
	}
	if _, err := grab(shell.Rect{X: 0, Y: 0, W: 1, H: 1}, 1); err != nil {
		return false
	}
	return true
}
