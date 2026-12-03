//go:build windows

package main

import (
	"fmt"

	"github.com/cookrew/cookrew-app/native/core/desk"
	"github.com/cookrew/cookrew-app/native/core/shell"
)

// THE SCREENS' PICTURES ON WINDOWS (W5): GDI's, through core/desk. The
// displays are MyGo's (points, ids that are monitor handles), the pictures
// the monitors' own pixels; a display is matched to its monitor by that id.
// There is no grant to hold here: what stands in the way is the secure
// desktop (the lock screen, a UAC prompt), which pictures black, so then each
// display keeps its place with no picture, as Electron's empty thumbnail does.

// Frames captures every display, each fitted to maxSide (its long side).
func (n *nShell) Frames(maxSide int) ([]shell.Frame, error) {
	displays := n.Displays()
	out := make([]shell.Frame, 0, len(displays))
	mons, err := desk.Monitors()
	if err != nil {
		return nil, err
	}
	if st, err := desk.Session(); err == nil && st.Locked {
		for _, d := range displays {
			out = append(out, shell.Frame{DisplayID: d.ID})
		}
		return out, nil
	}
	for _, d := range displays {
		mon, ok := desk.Pick(mons, d.ID)
		if !ok {
			out = append(out, shell.Frame{DisplayID: d.ID})
			continue
		}
		shot, err := grabPixels(mon.Rect, maxSide)
		if err != nil {
			out = append(out, shell.Frame{DisplayID: d.ID})
			continue
		}
		out = append(out, shell.Frame{DisplayID: d.ID, JPEG: shot.jpeg, Width: float64(shot.w), Height: float64(shot.h)})
	}
	return out, nil
}

// Rect captures one area of the screen, in points: on the display that holds
// its middle, cut to it.
func (n *nShell) Rect(r shell.Rect, maxSide int) ([]byte, error) {
	mons, err := desk.Monitors()
	if err != nil {
		return nil, err
	}
	cx, cy := r.X+r.W/2, r.Y+r.H/2
	for _, d := range n.Displays() {
		if cx < d.X || cx >= d.X+d.W || cy < d.Y || cy >= d.Y+d.H {
			continue
		}
		mon, ok := desk.Pick(mons, d.ID)
		if !ok {
			break
		}
		area, ok := desk.Area(desk.Box{X: r.X, Y: r.Y, W: r.W, H: r.H}, desk.Box{X: d.X, Y: d.Y, W: d.W, H: d.H}, d.ScaleFactor, mon)
		if !ok {
			break
		}
		shot, err := grabPixels(area, maxSide)
		if err != nil {
			return nil, err
		}
		return shot.jpeg, nil
	}
	return nil, fmt.Errorf("no area to capture")
}

// ScreenRecording says whether this app can picture the screen: Windows asks
// no grant, so it is one pixel of the primary display, taken.
func (n *nShell) ScreenRecording() bool {
	mons, err := desk.Monitors()
	if err != nil {
		return false
	}
	m, ok := desk.Pick(mons, "")
	if !ok {
		return false
	}
	_, err = desk.Capture(desk.Rect{X: m.Rect.X, Y: m.Rect.Y, W: 1, H: 1})
	return err == nil
}

// grabPixels is one capture of an area, in pixels, fitted to maxSide: the
// desk's frame (desk.Shoot), the one its tests take too.
func grabPixels(r desk.Rect, maxSide int) (shot, error) {
	s, err := desk.Shoot(r, maxSide)
	if err != nil {
		return shot{}, err
	}
	return shot{jpeg: s.JPEG, w: s.W, h: s.H}, nil
}
