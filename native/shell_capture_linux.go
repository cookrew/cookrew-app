//go:build linux && !android

package main

import (
	"errors"
	"fmt"
	"sync"
	"unsafe"

	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/ebitengine/purego"
)

// THE SCREENS' PICTURES ON LINUX, AS X11 GIVES THEM. The Mac's screencapture is
// not here (shell_capture_other.go), and every frame of a Linux screen or window
// card came back empty: its live view never left "loading". libX11 is opened
// as MyGo opens GTK (purego, no cgo: the Linux build is CGO_ENABLED=0), and its
// root window read with XGetImage. A Wayland session's X server (Xwayland) shows
// only X clients; the daemon says so on the card (linux-screen.ts).

// xImage is Xlib's XImage up to the masks, as it lies in memory on a 64-bit system.
type xImage struct {
	width, height, xoffset, format                                             int32
	data                                                                       unsafe.Pointer
	byteOrder, bitmapUnit, bitmapBitOrder, bitmapPad, depth, bytesPerLine, bpp int32
	redMask, greenMask, blueMask                                               uint64
}

const (
	xZPixmap   = 2
	xMSBFirst  = 1
	xAllPlanes = ^uint64(0)
)

// x11 is the one connection, opened at the first capture. Xlib is not thread
// safe as opened here, so every call is made holding its lock.
var x11 struct {
	sync.Mutex
	tried   bool
	err     error
	display uintptr
	screen  int32
	root    uintptr

	width, height func(display uintptr, screen int32) int32
	getImage      func(display, drawable uintptr, x, y int32, w, h uint32, planes uint64, format int32) unsafe.Pointer
	destroyImage  func(image unsafe.Pointer) int32
}

// x11Quiet answers an X error with nothing: Xlib's own handler ends the process.
var x11Quiet = purego.NewCallback(func(display, event uintptr) uintptr { return 0 })

func x11Open() (err error) {
	if x11.tried {
		return x11.err
	}
	x11.tried = true
	defer func() {
		// RegisterLibFunc panics on a missing symbol: an X library too old or too odd.
		if r := recover(); r != nil {
			err = fmt.Errorf("the X11 library could not be used: %v", r)
		}
		x11.err = err
	}()
	lib, err := purego.Dlopen("libX11.so.6", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return fmt.Errorf("no X11 library on this machine: %w", err)
	}
	var open func(name unsafe.Pointer) uintptr
	var defaultScreen func(display uintptr) int32
	var rootWindow func(display uintptr, screen int32) uintptr
	var setErrorHandler func(handler uintptr) uintptr
	purego.RegisterLibFunc(&open, lib, "XOpenDisplay")
	purego.RegisterLibFunc(&defaultScreen, lib, "XDefaultScreen")
	purego.RegisterLibFunc(&rootWindow, lib, "XRootWindow")
	purego.RegisterLibFunc(&setErrorHandler, lib, "XSetErrorHandler")
	purego.RegisterLibFunc(&x11.width, lib, "XDisplayWidth")
	purego.RegisterLibFunc(&x11.height, lib, "XDisplayHeight")
	purego.RegisterLibFunc(&x11.getImage, lib, "XGetImage")
	purego.RegisterLibFunc(&x11.destroyImage, lib, "XDestroyImage")
	setErrorHandler(x11Quiet)
	display := open(nil)
	if display == 0 {
		return errors.New("no X display to read (DISPLAY is not set, or the X server refused)")
	}
	x11.display = display
	x11.screen = defaultScreen(display)
	x11.root = rootWindow(display, x11.screen)
	return nil
}

// grab is one area of the X screen, in its pixels, fitted to maxSide.
func grab(r shell.Rect, maxSide int) (shot, error) {
	if maxSide <= 0 {
		maxSide = 1280
	}
	pixels, err := x11Read(r)
	if err != nil {
		return shot{}, err
	}
	img, err := pixels.rgba()
	if err != nil {
		return shot{}, err
	}
	return shotOf(img, maxSide)
}

// x11Read copies the area's pixels out of X before its image is let go.
func x11Read(r shell.Rect) (x11Pixels, error) {
	x11.Lock()
	defer x11.Unlock()
	if err := x11Open(); err != nil {
		return x11Pixels{}, err
	}
	x, y, w, h, ok := x11Area(r.X, r.Y, r.W, r.H, int(x11.width(x11.display, x11.screen)), int(x11.height(x11.display, x11.screen)))
	if !ok {
		return x11Pixels{}, errors.New("no area to capture on the X screen")
	}
	p := x11.getImage(x11.display, x11.root, int32(x), int32(y), uint32(w), uint32(h), xAllPlanes, xZPixmap)
	if p == nil {
		return x11Pixels{}, errors.New("the X server gave no picture of the screen")
	}
	defer x11.destroyImage(p)
	img := (*xImage)(p)
	if img.data == nil || img.bytesPerLine < 1 || img.height < 1 {
		return x11Pixels{}, errors.New("the X server gave an empty picture")
	}
	data := make([]byte, int(img.bytesPerLine)*int(img.height))
	copy(data, unsafe.Slice((*byte)(img.data), len(data)))
	return x11Pixels{
		data: data, width: int(img.width), height: int(img.height), stride: int(img.bytesPerLine),
		bitsPerPixel: int(img.bpp), msbFirst: img.byteOrder == xMSBFirst,
		redMask: img.redMask, greenMask: img.greenMask, blueMask: img.blueMask,
	}, nil
}

// Frames captures every display, each fitted to maxSide. MyGo gives a display's
// bounds in its points; X reads pixels, so each is scaled by its factor.
func (n *nShell) Frames(maxSide int) ([]shell.Frame, error) {
	displays := n.Displays()
	out := make([]shell.Frame, 0, len(displays))
	for _, d := range displays {
		scale := d.ScaleFactor
		if scale <= 0 {
			scale = 1
		}
		got, err := grab(shell.Rect{X: d.X * scale, Y: d.Y * scale, W: d.W * scale, H: d.H * scale}, maxSide)
		// A display that cannot be read keeps its place with no picture, as on the Mac.
		if err != nil {
			out = append(out, shell.Frame{DisplayID: d.ID})
			continue
		}
		out = append(out, shell.Frame{DisplayID: d.ID, JPEG: got.jpeg, Width: float64(got.w), Height: float64(got.h)})
	}
	return out, nil
}

// Rect captures one area of the screen, in X pixels.
func (n *nShell) Rect(r shell.Rect, maxSide int) ([]byte, error) {
	got, err := grab(r, maxSide)
	if err != nil {
		return nil, err
	}
	return got.jpeg, nil
}

// ScreenRecording: X has no grant to ask. The screen can be read when one pixel can.
func (n *nShell) ScreenRecording() bool {
	_, err := x11Read(shell.Rect{W: 1, H: 1})
	return err == nil
}
