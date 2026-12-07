//go:build windows && (amd64 || arm64)

package desk

import (
	"errors"
	"fmt"
	"image"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

// THE WINDOWS DESK, through user32 and gdi32 alone (no cgo, no helper).
//
// THE APP IS PER-MONITOR DPI AWARE (MyGo sets PMv2 at start), so every
// coordinate here is a physical pixel of the virtual desktop: the monitors'
// rects, BitBlt's source, SetCursorPos, and the space SendInput's absolute
// coordinates are normalized over. A monitor left of or above the primary has
// a negative origin.
//
// WHAT WINDOWS WILL NOT DO, said rather than failed silently:
//
//   - The lock screen, a UAC prompt and Ctrl+Alt+Del are the secure desktop:
//     a picture of it is black and input to it is dropped. When the input
//     desktop cannot be opened, or is not the user's ("Default"), the session
//     is locked (Session) and Send refuses.
//   - A window of a process with a higher integrity level (run as
//     administrator) takes no input from this one (UIPI), and SendInput says
//     nothing about it. Send asks first: the window under the point for the
//     pointer, the foreground window for keys; higher, or unreadable, is
//     refused in a sentence.

// Supported says this build has a desk.
const Supported = true

var (
	user32 = syscall.NewLazyDLL("user32.dll")
	gdi32  = syscall.NewLazyDLL("gdi32.dll")

	procEnumDisplayMonitors       = user32.NewProc("EnumDisplayMonitors")
	procGetMonitorInfoW           = user32.NewProc("GetMonitorInfoW")
	procGetDC                     = user32.NewProc("GetDC")
	procReleaseDC                 = user32.NewProc("ReleaseDC")
	procSendInput                 = user32.NewProc("SendInput")
	procSetCursorPos              = user32.NewProc("SetCursorPos")
	procGetCursorPos              = user32.NewProc("GetCursorPos")
	procMapVirtualKeyW            = user32.NewProc("MapVirtualKeyW")
	procOpenInputDesktop          = user32.NewProc("OpenInputDesktop")
	procCloseDesktop              = user32.NewProc("CloseDesktop")
	procGetUserObjectInformationW = user32.NewProc("GetUserObjectInformationW")
	procGetSystemMetrics          = user32.NewProc("GetSystemMetrics")
	procWindowFromPoint           = user32.NewProc("WindowFromPoint")
	procGetAncestor               = user32.NewProc("GetAncestor")
	procGetForegroundWindow       = user32.NewProc("GetForegroundWindow")
	procGetWindowThreadProcessId  = user32.NewProc("GetWindowThreadProcessId")

	procCreateCompatibleDC = gdi32.NewProc("CreateCompatibleDC")
	procDeleteDC           = gdi32.NewProc("DeleteDC")
	procCreateDIBSection   = gdi32.NewProc("CreateDIBSection")
	procSelectObject       = gdi32.NewProc("SelectObject")
	procDeleteObject       = gdi32.NewProc("DeleteObject")
	procBitBlt             = gdi32.NewProc("BitBlt")
	procGdiFlush           = gdi32.NewProc("GdiFlush")
)

// MARK: the monitors

type rect32 struct{ Left, Top, Right, Bottom int32 }

// monitorInfoEx is MONITORINFOEXW.
type monitorInfoEx struct {
	Size    uint32
	Monitor rect32
	Work    rect32
	Flags   uint32
	Device  [32]uint16
}

const monitorPrimary = 1

var (
	enumOnce sync.Once
	enumCB   uintptr
	enumMu   sync.Mutex
	enumSink func(uintptr)
)

// Monitors are the displays, in physical pixels, as the system lays them out.
func Monitors() ([]Monitor, error) {
	enumOnce.Do(func() {
		// One callback for the life of the process: Windows keeps a few thousand at most.
		enumCB = syscall.NewCallback(func(h, _, _, _ uintptr) uintptr {
			if enumSink != nil {
				enumSink(h)
			}
			return 1
		})
	})
	enumMu.Lock()
	defer enumMu.Unlock()
	var out []Monitor
	enumSink = func(h uintptr) {
		info := monitorInfoEx{Size: uint32(unsafe.Sizeof(monitorInfoEx{}))}
		if r, _, _ := procGetMonitorInfoW.Call(h, uintptr(unsafe.Pointer(&info))); r == 0 {
			return
		}
		m := info.Monitor
		out = append(out, Monitor{
			// As MyGo names it (internal/windows · Displays: int64(handle)).
			ID:      strconv.FormatInt(int64(h), 10),
			Rect:    Rect{X: int(m.Left), Y: int(m.Top), W: int(m.Right - m.Left), H: int(m.Bottom - m.Top)},
			Primary: info.Flags&monitorPrimary != 0,
		})
	}
	r, _, err := procEnumDisplayMonitors.Call(0, 0, enumCB, 0)
	enumSink = nil
	if r == 0 {
		return nil, fmt.Errorf("desk: the displays could not be listed: %v", err)
	}
	return out, nil
}

// virtualScreen is the virtual desktop, every monitor's rect together.
func virtualScreen() Rect {
	metric := func(i uintptr) int {
		v, _, _ := procGetSystemMetrics.Call(i)
		return int(int32(v))
	}
	// SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN
	return Rect{X: metric(76), Y: metric(77), W: metric(78), H: metric(79)}
}

// MARK: pictures

// bitmapInfo is BITMAPINFO with one (unused) colour.
type bitmapInfo struct {
	Size          uint32
	Width         int32
	Height        int32
	Planes        uint16
	BitCount      uint16
	Compression   uint32
	SizeImage     uint32
	XPelsPerMeter int32
	YPelsPerMeter int32
	ClrUsed       uint32
	ClrImportant  uint32
	Colors        [1]uint32
}

const (
	srcCopy    = 0x00CC0020
	captureBlt = 0x40000000 // layered windows too: tooltips, menus, many apps' own frames
	dibRGB     = 0
)

// Capture is a picture of r, in physical pixels, as the user sees it. On the
// secure desktop it is black: ask Session first.
func Capture(r Rect) (*image.RGBA, error) {
	if r.W < 1 || r.H < 1 {
		return nil, errors.New("desk: no area to capture")
	}
	// A DC is its thread's: get, use and release it on one.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	screen, _, err := procGetDC.Call(0)
	if screen == 0 {
		return nil, fmt.Errorf("desk: the screen could not be read: %v", err)
	}
	defer procReleaseDC.Call(0, screen)
	mem, _, err := procCreateCompatibleDC.Call(screen)
	if mem == 0 {
		return nil, fmt.Errorf("desk: the screen could not be read: %v", err)
	}
	defer procDeleteDC.Call(mem)
	// Top-down (negative height), 32 bits a pixel: rows in reading order, BGRX.
	bi := bitmapInfo{Width: int32(r.W), Height: -int32(r.H), Planes: 1, BitCount: 32, Compression: dibRGB}
	bi.Size = uint32(unsafe.Offsetof(bi.Colors))
	var bits unsafe.Pointer
	bmp, _, err := procCreateDIBSection.Call(screen, uintptr(unsafe.Pointer(&bi)), dibRGB, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if bmp == 0 || bits == nil {
		return nil, fmt.Errorf("desk: no room for a %d×%d picture: %v", r.W, r.H, err)
	}
	defer procDeleteObject.Call(bmp)
	old, _, _ := procSelectObject.Call(mem, bmp)
	defer procSelectObject.Call(mem, old)
	// The source origin may be negative: the callee reads the low 32 bits as an int.
	if ok, _, err := procBitBlt.Call(mem, 0, 0, uintptr(r.W), uintptr(r.H), screen, uintptr(r.X), uintptr(r.Y), srcCopy|captureBlt); ok == 0 {
		return nil, fmt.Errorf("desk: the screen could not be copied: %v", err)
	}
	// GDI may still be drawing into the section: done before its bytes are read.
	procGdiFlush.Call()
	img := image.NewRGBA(image.Rect(0, 0, r.W, r.H))
	src := unsafe.Slice((*byte)(bits), r.W*r.H*4)
	for i := 0; i < len(src); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = src[i+2], src[i+1], src[i], 0xff
	}
	return img, nil
}

// MARK: the session

const (
	desktopReadObjects = 0x0001
	uoiName            = 2
)

// Session says whether the user's desktop is the one taking input: not when
// the lock screen, a UAC prompt or Ctrl+Alt+Del's is (the secure desktop),
// which this process may not open.
func Session() (State, error) {
	h, _, _ := procOpenInputDesktop.Call(0, 0, desktopReadObjects)
	if h == 0 {
		return State{Locked: true}, nil
	}
	defer procCloseDesktop.Call(h)
	var buf [128]uint16
	var n uint32
	if ok, _, err := procGetUserObjectInformationW.Call(h, uoiName, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)*2), uintptr(unsafe.Pointer(&n))); ok == 0 {
		return State{}, fmt.Errorf("desk: the input desktop could not be named: %v", err)
	}
	name := syscall.UTF16ToString(buf[:])
	return State{Locked: !strings.EqualFold(name, "Default"), Desktop: name}, nil
}

// Cursor is where the pointer is.
func Cursor() (int, int) {
	var p struct{ X, Y int32 }
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
	return int(p.X), int(p.Y)
}

// MARK: who may be driven (UIPI)

// The integrity levels' RIDs (S-1-16-<rid>).
const (
	tokenIntegrityLevel            = 25
	processQueryLimitedInformation = 0x1000
	gaRoot                         = 2
	// IntegrityMedium is a user's ordinary process; IntegrityHigh one run as administrator.
	IntegrityMedium = 0x2000
	IntegrityHigh   = 0x3000
)

// ErrElevated is the sentence for a window this process may not drive.
var ErrElevated = errors.New("That window runs as administrator, so Windows does not let Cookrew click or type into it. Use it at the PC, or run it without administrator rights")

// integrityOf is a process's integrity level (its mandatory label's RID).
func integrityOf(pid uint32) (uint32, error) {
	var h syscall.Handle
	var err error
	if pid == 0 {
		h, err = syscall.GetCurrentProcess()
	} else {
		h, err = syscall.OpenProcess(processQueryLimitedInformation, false, pid)
	}
	if err != nil {
		return 0, err
	}
	if pid != 0 {
		defer syscall.CloseHandle(h)
	}
	var tok syscall.Token
	if err := syscall.OpenProcessToken(h, syscall.TOKEN_QUERY, &tok); err != nil {
		return 0, err
	}
	defer tok.Close()
	buf := make([]byte, 64)
	var n uint32
	for {
		err := syscall.GetTokenInformation(tok, tokenIntegrityLevel, &buf[0], uint32(len(buf)), &n)
		if err == nil {
			break
		}
		if err != syscall.ERROR_INSUFFICIENT_BUFFER || int(n) <= len(buf) {
			return 0, err
		}
		buf = make([]byte, n)
	}
	// TOKEN_MANDATORY_LABEL is a SID_AND_ATTRIBUTES, as TOKEN_USER is.
	label := (*syscall.Tokenuser)(unsafe.Pointer(&buf[0]))
	sid, err := label.User.Sid.String()
	if err != nil {
		return 0, err
	}
	return ridOf(sid)
}

// ridOf is a mandatory label's level: the last part of S-1-16-<rid>.
func ridOf(sid string) (uint32, error) {
	if !strings.HasPrefix(sid, "S-1-16-") {
		return 0, fmt.Errorf("desk: %q is no integrity label", sid)
	}
	v, err := strconv.ParseUint(sid[len("S-1-16-"):], 10, 32)
	return uint32(v), err
}

var (
	ownOnce  sync.Once
	ownLevel uint32
	ownErr   error
)

// Integrity is this process's own integrity level, read once: it does not change.
func Integrity() (uint32, error) {
	ownOnce.Do(func() { ownLevel, ownErr = integrityOf(0) })
	return ownLevel, ownErr
}

// windowAt is the top-level window under a pixel.
func windowAt(x, y int) uintptr {
	// A POINT by value: one register, x in the low half.
	pt := uintptr(uint32(int32(x))) | uintptr(uint32(int32(y)))<<32
	w, _, _ := procWindowFromPoint.Call(pt)
	if w == 0 {
		return 0
	}
	root, _, _ := procGetAncestor.Call(w, gaRoot)
	if root != 0 {
		return root
	}
	return w
}

// mayDrive says whether input sent to w would reach it: its process's level is
// no higher than this one's. A window that cannot be asked about is taken for
// one that may not be driven, since that is what an unreadable process is.
func mayDrive(w uintptr) error {
	if w == 0 {
		return nil // the desktop's own background: nobody's to refuse
	}
	var pid uint32
	procGetWindowThreadProcessId.Call(w, uintptr(unsafe.Pointer(&pid)))
	if pid == 0 {
		return nil
	}
	mine, err := Integrity()
	if err != nil {
		return nil // nothing to compare with: let Windows decide
	}
	theirs, err := integrityOf(pid)
	if err != nil || theirs > mine {
		return ErrElevated
	}
	return nil
}

// WindowFromPointMayDrive and ForegroundMayDrive are the two questions Send
// asks, for the tests.
func WindowFromPointMayDrive(x, y int) error { return mayDrive(windowAt(x, y)) }

func ForegroundMayDrive() error {
	w, _, _ := procGetForegroundWindow.Call()
	return mayDrive(w)
}

// MARK: input

const (
	inputMouse    = 0
	inputKeyboard = 1

	mouseMove      = 0x0001
	mouseLeftDown  = 0x0002
	mouseLeftUp    = 0x0004
	mouseRightDown = 0x0008
	mouseRightUp   = 0x0010
	mouseMidDown   = 0x0020
	mouseMidUp     = 0x0040
	mouseWheel     = 0x0800
	mouseHWheel    = 0x1000
	mouseVirtual   = 0x4000
	mouseAbsolute  = 0x8000

	keyExtended = 0x0001
	keyUp       = 0x0002
	keyUnicode  = 0x0004

	mapVKToVSC = 0
)

// mouseInput and keybdInput are MOUSEINPUT and KEYBDINPUT; input is INPUT,
// whose union is MOUSEINPUT's 32 bytes on a 64-bit Windows.
type mouseInput struct {
	Dx, Dy    int32
	MouseData uint32
	Flags     uint32
	Time      uint32
	ExtraInfo uintptr
}

type keybdInput struct {
	Vk, Scan  uint16
	Flags     uint32
	Time      uint32
	ExtraInfo uintptr
}

type input struct {
	Type uint32
	_    uint32
	Data [32]byte
}

// The layout SendInput reads, checked when this compiles.
var (
	_ = [1]struct{}{}[unsafe.Sizeof(input{})-40]
	_ = [1]struct{}{}[unsafe.Sizeof(mouseInput{})-32]
	_ = [1]struct{}{}[unsafe.Sizeof(keybdInput{})-24]
)

func mouse(m mouseInput) input {
	in := input{Type: inputMouse}
	*(*mouseInput)(unsafe.Pointer(&in.Data)) = m
	return in
}

func keybd(k keybdInput) input {
	in := input{Type: inputKeyboard}
	*(*keybdInput)(unsafe.Pointer(&in.Data)) = k
	return in
}

var buttonFlags = [3][2]uint32{{mouseLeftDown, mouseLeftUp}, {mouseRightDown, mouseRightUp}, {mouseMidDown, mouseMidUp}}

// ErrLocked is the sentence for input while the secure desktop has it.
var ErrLocked = errors.New("This PC is locked, or a Windows prompt is in front: nothing can be clicked or typed until someone at the PC deals with it")

// sendMu keeps one gesture's events together: two cards' drags must not cross.
var sendMu sync.Mutex

// Send does events, in order, as if they were done at this PC. It refuses
// what Windows would drop without a word: anything while the session is
// locked, and the pointer or keys aimed at a window run as administrator. A
// button or key it pressed is let go again if it stops part way.
func Send(events []Event) error {
	sendMu.Lock()
	defer sendMu.Unlock()
	if st, err := Session(); err == nil && st.Locked {
		return ErrLocked
	}
	if err := aimed(events); err != nil {
		return err
	}
	virt := virtualScreen()
	var batch []input
	held := map[int]bool{}
	keys := map[uint16]bool{}
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		n, _, err := procSendInput.Call(uintptr(len(batch)), uintptr(unsafe.Pointer(&batch[0])), unsafe.Sizeof(input{}))
		want := len(batch)
		batch = batch[:0]
		if int(n) != want {
			if st, e := Session(); e == nil && st.Locked {
				return ErrLocked
			}
			return fmt.Errorf("desk: Windows took %d of %d input events: %v", n, want, err)
		}
		return nil
	}
	letGo := func() {
		batch = batch[:0]
		for b := range held {
			batch = append(batch, mouse(mouseInput{Flags: buttonFlags[b][1]}))
		}
		for vk := range keys {
			batch = append(batch, keybd(keybdInput{Vk: vk, Flags: keyUp}))
		}
		_ = flush()
	}
	for _, e := range events {
		var err error
		switch e.Kind {
		case Move:
			ax, ay := Absolute(e.X, e.Y, virt)
			batch = append(batch, mouse(mouseInput{Dx: ax, Dy: ay, Flags: mouseMove | mouseAbsolute | mouseVirtual}))
			if err = flush(); err == nil {
				// Pinned to the pixel: the normalized point is the pixel's, and this makes it so.
				procSetCursorPos.Call(uintptr(e.X), uintptr(e.Y))
			}
		case Down, Up:
			b := min(max(e.Button, 0), 2)
			i := 0
			if e.Kind == Up {
				i = 1
				delete(held, b)
			} else {
				held[b] = true
			}
			batch = append(batch, mouse(mouseInput{Flags: buttonFlags[b][i]}))
		case Wheel:
			batch = append(batch, mouse(mouseInput{MouseData: uint32(int32(e.Delta)), Flags: mouseWheel}))
		case HWheel:
			batch = append(batch, mouse(mouseInput{MouseData: uint32(int32(e.Delta)), Flags: mouseHWheel}))
		case Key:
			scan, _, _ := procMapVirtualKeyW.Call(uintptr(e.VK), mapVKToVSC)
			flags := uint32(0)
			if e.Extended {
				flags |= keyExtended
			}
			if e.Up {
				flags |= keyUp
				delete(keys, e.VK)
			} else {
				keys[e.VK] = true
			}
			batch = append(batch, keybd(keybdInput{Vk: e.VK, Scan: uint16(scan), Flags: flags}))
		case Unit:
			flags := uint32(keyUnicode)
			if e.Up {
				flags |= keyUp
			}
			batch = append(batch, keybd(keybdInput{Scan: e.Unit, Flags: flags}))
		case Wait:
			if err = flush(); err == nil {
				time.Sleep(e.Wait)
			}
		}
		if err != nil {
			letGo()
			return err
		}
	}
	if err := flush(); err != nil {
		letGo()
		return err
	}
	return nil
}

// aimed refuses events Windows would drop for the window they reach: the
// pointer's, at its first point; the keys', the foreground window's.
func aimed(events []Event) error {
	for _, e := range events {
		if e.Kind == Move {
			if err := mayDrive(windowAt(e.X, e.Y)); err != nil {
				return err
			}
			break
		}
	}
	for _, e := range events {
		if e.Kind == Key || e.Kind == Unit {
			return ForegroundMayDrive()
		}
	}
	return nil
}
