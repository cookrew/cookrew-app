//go:build windows && (amd64 || arm64)

package desktest

import (
	"fmt"
	"runtime"
	"sync"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")

	procGetModuleHandleW              = kernel32.NewProc("GetModuleHandleW")
	procRegisterClassExW              = user32.NewProc("RegisterClassExW")
	procCreateWindowExW               = user32.NewProc("CreateWindowExW")
	procDefWindowProcW                = user32.NewProc("DefWindowProcW")
	procGetMessageW                   = user32.NewProc("GetMessageW")
	procTranslateMessage              = user32.NewProc("TranslateMessage")
	procDispatchMessageW              = user32.NewProc("DispatchMessageW")
	procPostMessageW                  = user32.NewProc("PostMessageW")
	procSendMessageW                  = user32.NewProc("SendMessageW")
	procDestroyWindow                 = user32.NewProc("DestroyWindow")
	procPostQuitMessage               = user32.NewProc("PostQuitMessage")
	procGetWindowRect                 = user32.NewProc("GetWindowRect")
	procGetKeyState                   = user32.NewProc("GetKeyState")
	procUpdateWindow                  = user32.NewProc("UpdateWindow")
	procSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	procCreateSolidBrush              = gdi32.NewProc("CreateSolidBrush")
)

// The messages a test window hears, and the keys a test asks about.
const (
	KeyDown     = 0x0100
	KeyUp       = 0x0101
	Char        = 0x0102
	MouseMove   = 0x0200
	LButtonDown = 0x0201
	LButtonUp   = 0x0202
	MouseWheel  = 0x020A
	MouseHWheel = 0x020E

	VKControl = 0x11
	VKUp      = 0x26

	wmDestroy = 0x0002
	wmClose   = 0x0010
	wmGetText = 0x000D
	mkLButton = 0x0001

	wsPopup        = 0x80000000
	wsChild        = 0x40000000
	wsVisible      = 0x10000000
	wsExTopmost    = 0x00000008
	wsExToolWindow = 0x00000080
	esMultiline    = 0x0004
	esAutoVScroll  = 0x0040
	esWantReturn   = 0x1000
)

// wndClassEx is WNDCLASSEXW; msgT is MSG; rect32 is RECT.
type wndClassEx struct {
	Size       uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   uintptr
	Icon       uintptr
	Cursor     uintptr
	Background uintptr
	MenuName   *uint16
	ClassName  *uint16
	IconSm     uintptr
}

type msgT struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      struct{ X, Y int32 }
	Private uint32
}

type rect32 struct{ Left, Top, Right, Bottom int32 }

// PerMonitorAware makes this process's coordinates physical pixels, as the
// app's are (MyGo sets per-monitor v2 as it starts). Only the first call in a
// process counts.
func PerMonitorAware() {
	procSetProcessDpiAwarenessContext.Call(^uintptr(3)) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
}

// Heard is one message a test window was sent.
type Heard struct {
	Msg            uint32
	WParam, LParam uintptr
	// Ctrl was down as the window read the message.
	Ctrl bool
}

// Client is a mouse message's point in the window's client area.
func (h Heard) Client() (int, int) { return int(int16(h.LParam)), int(int16(h.LParam >> 16)) }

// Wheel is a wheel message's turn (120 a notch; up and right are positive).
func (h Heard) Wheel() int { return int(int16(h.WParam >> 16)) }

// Window is a window of the test's own: topmost, run on its own thread, closed
// when the test ends.
type Window struct {
	hwnd, edit uintptr
	heard      chan Heard
}

var (
	windowsMu sync.Mutex
	byHandle  = map[uintptr]*Window{}
	wndProc   = syscall.NewCallback(func(hwnd, msg, wparam, lparam uintptr) uintptr {
		switch uint32(msg) {
		case MouseMove:
			if wparam&mkLButton == 0 {
				break
			}
			fallthrough
		case LButtonDown, LButtonUp, MouseWheel, MouseHWheel, KeyDown, KeyUp, Char:
			state, _, _ := procGetKeyState.Call(VKControl)
			windowsMu.Lock()
			w := byHandle[hwnd]
			windowsMu.Unlock()
			if w != nil {
				select {
				case w.heard <- Heard{Msg: uint32(msg), WParam: wparam, LParam: lparam, Ctrl: state&0x8000 != 0}:
				default:
				}
			}
		case wmClose:
			procDestroyWindow.Call(hwnd)
			return 0
		case wmDestroy:
			procPostQuitMessage.Call(0)
			return 0
		}
		r, _, _ := procDefWindowProcW.Call(hwnd, msg, wparam, lparam)
		return r
	})
)

// Open puts up a window painted a colour (0x00BBGGRR) at x, y, width, height
// (physical pixels of the virtual desktop); with edit, a multi-line edit
// control fills it and takes what is typed.
func Open(t testing.TB, x, y, width, height int, bgr uint32, edit bool) *Window {
	t.Helper()
	w := &Window{heard: make(chan Heard, 1024)}
	ready := make(chan error, 1)
	go func() {
		// A window's messages come to the thread that made it.
		runtime.LockOSThread()
		inst, _, _ := procGetModuleHandleW.Call(0)
		name, _ := syscall.UTF16PtrFromString(fmt.Sprintf("CookrewDeskTest%06x", bgr))
		brush, _, _ := procCreateSolidBrush.Call(uintptr(bgr))
		wc := wndClassEx{WndProc: wndProc, Instance: inst, Background: brush, ClassName: name}
		wc.Size = uint32(unsafe.Sizeof(wc))
		// A colour's class is made once; a second registration fails and the first stands.
		procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
		hwnd, _, err := procCreateWindowExW.Call(wsExTopmost|wsExToolWindow, uintptr(unsafe.Pointer(name)), 0, wsPopup|wsVisible,
			uintptr(x), uintptr(y), uintptr(width), uintptr(height), 0, 0, inst, 0)
		if hwnd == 0 {
			ready <- fmt.Errorf("the test window could not be made: %v", err)
			return
		}
		w.hwnd = hwnd
		windowsMu.Lock()
		byHandle[hwnd] = w
		windowsMu.Unlock()
		if edit {
			cls, _ := syscall.UTF16PtrFromString("EDIT")
			w.edit, _, err = procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(cls)), 0, wsChild|wsVisible|esMultiline|esAutoVScroll|esWantReturn,
				0, 0, uintptr(width), uintptr(height), hwnd, 1, inst, 0)
			if w.edit == 0 {
				ready <- fmt.Errorf("the edit control could not be made: %v", err)
				return
			}
		}
		procUpdateWindow.Call(hwnd)
		ready <- nil
		var m msgT
		for {
			got, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
			if int32(got) <= 0 {
				break
			}
			procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
			procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
		}
		windowsMu.Lock()
		delete(byHandle, hwnd)
		windowsMu.Unlock()
	}()
	if err := <-ready; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { procPostMessageW.Call(w.hwnd, wmClose, 0, 0) })
	// Painted, and composed onto the screen.
	time.Sleep(400 * time.Millisecond)
	return w
}

// Rect is where the window is, in physical pixels.
func (w *Window) Rect() (x, y, width, height int) {
	var r rect32
	procGetWindowRect.Call(w.hwnd, uintptr(unsafe.Pointer(&r)))
	return int(r.Left), int(r.Top), int(r.Right - r.Left), int(r.Bottom - r.Top)
}

// Await is the first message the window hears that matches, within a few seconds.
func (w *Window) Await(t testing.TB, what string, match func(Heard) bool) Heard {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case h := <-w.heard:
			if match(h) {
				return h
			}
		case <-deadline:
			t.Fatalf("the window never heard %s", what)
		}
	}
}

// Drain forgets what the window has heard so far.
func (w *Window) Drain() {
	for {
		select {
		case <-w.heard:
		default:
			return
		}
	}
}

// Never fails the test if the window hears what matches within the time given.
func (w *Window) Never(t testing.TB, what string, within time.Duration, match func(Heard) bool) {
	t.Helper()
	deadline := time.After(within)
	for {
		select {
		case h := <-w.heard:
			if match(h) {
				t.Fatalf("the window heard %s", what)
			}
		case <-deadline:
			return
		}
	}
}

// Text is what the edit control holds.
func (w *Window) Text() string {
	buf := make([]uint16, 1024)
	n, _, _ := procSendMessageW.Call(w.edit, wmGetText, uintptr(len(buf)), uintptr(unsafe.Pointer(&buf[0])))
	return syscall.UTF16ToString(buf[:n])
}

// WaitText waits a few seconds for the edit control to hold want.
func (w *Window) WaitText(t testing.TB, want string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	got := ""
	for time.Now().Before(deadline) {
		if got = w.Text(); got == want {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("the edit control holds %q, not %q", got, want)
}
