//go:build windows && (amd64 || arm64)

package desk

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

// THE DESK ON A REAL WINDOWS DESKTOP (the runner's): windows of this test's
// own, put up where it chooses, pictured and driven as a phone would.
//
// The read-only checks run wherever the tests run. The ones that move the
// pointer and type (live) run only with COOKREW_DESK_LIVE=1, alone on a desktop
// (W5's own CI job, .github/workflows/native-windows-desk.yml): never beside
// other tests that use the screen, never on somebody's own PC under their hands.
// With COOKREW_DESK_SHOTS set they keep pictures there for a person to look at.

var (
	kernel32t                         = syscall.NewLazyDLL("kernel32.dll")
	procGetModuleHandleW              = kernel32t.NewProc("GetModuleHandleW")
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

const (
	wmDestroy     = 0x0002
	wmClose       = 0x0010
	wmGetText     = 0x000D
	wmKeyDown     = 0x0100
	wmKeyUp       = 0x0101
	wmChar        = 0x0102
	wmMouseMove   = 0x0200
	wmLButtonDown = 0x0201
	wmLButtonUp   = 0x0202
	wmMouseWheel  = 0x020A
	wmMouseHWheel = 0x020E
	mkLButton     = 0x0001

	wsPopup        = 0x80000000
	wsChild        = 0x40000000
	wsVisible      = 0x10000000
	wsExTopmost    = 0x00000008
	wsExToolWindow = 0x00000080
	esMultiline    = 0x0004
	esAutoVScroll  = 0x0040
	esWantReturn   = 0x1000
	vkControl      = 0x11
)

// wndClassEx is WNDCLASSEXW; msgT is MSG.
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

func TestMain(m *testing.M) {
	// What the app does as it starts (MyGo): every coordinate a physical pixel.
	procSetProcessDpiAwarenessContext.Call(^uintptr(3)) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
	os.Exit(m.Run())
}

func live(t *testing.T) {
	t.Helper()
	if os.Getenv("COOKREW_DESK_LIVE") != "1" {
		t.Skip("moves the pointer and types: only alone on a desktop, with COOKREW_DESK_LIVE=1")
	}
	if st, err := Session(); err != nil || st.Locked {
		t.Fatalf("the desktop is not the user's: %+v %v", st, err)
	}
}

// seen is one message a test window was sent.
type seen struct {
	msg    uint32
	wparam uintptr
	lparam uintptr
	ctrl   bool
}

func (s seen) client() (int, int) { return int(int16(s.lparam)), int(int16(s.lparam >> 16)) }

type window struct {
	hwnd, edit uintptr
	got        chan seen
}

var (
	windowsMu sync.Mutex
	byHandle  = map[uintptr]*window{}
	wndProc   = syscall.NewCallback(func(hwnd, msg, wparam, lparam uintptr) uintptr {
		switch uint32(msg) {
		case wmMouseMove:
			if wparam&mkLButton == 0 {
				break
			}
			fallthrough
		case wmLButtonDown, wmLButtonUp, wmMouseWheel, wmMouseHWheel, wmKeyDown, wmKeyUp, wmChar:
			state, _, _ := procGetKeyState.Call(vkControl)
			windowsMu.Lock()
			w := byHandle[hwnd]
			windowsMu.Unlock()
			if w != nil {
				select {
				case w.got <- seen{msg: uint32(msg), wparam: wparam, lparam: lparam, ctrl: state&0x8000 != 0}:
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

// open puts up a window of a colour at r, on its own thread, topmost; with
// edit, a multi-line edit control fills it.
func open(t *testing.T, r Rect, bgr uint32, edit bool) *window {
	t.Helper()
	w := &window{got: make(chan seen, 1024)}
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
			uintptr(r.X), uintptr(r.Y), uintptr(r.W), uintptr(r.H), 0, 0, inst, 0)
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
				0, 0, uintptr(r.W), uintptr(r.H), hwnd, 1, inst, 0)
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

func (w *window) rect() Rect {
	var r rect32
	procGetWindowRect.Call(w.hwnd, uintptr(unsafe.Pointer(&r)))
	return Rect{X: int(r.Left), Y: int(r.Top), W: int(r.Right - r.Left), H: int(r.Bottom - r.Top)}
}

// await is the first message that matches, within a few seconds.
func (w *window) await(t *testing.T, what string, match func(seen) bool) seen {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case s := <-w.got:
			if match(s) {
				return s
			}
		case <-deadline:
			t.Fatalf("the window never heard %s", what)
		}
	}
}

func (w *window) text() string {
	buf := make([]uint16, 1024)
	n, _, _ := procSendMessageW.Call(w.edit, wmGetText, uintptr(len(buf)), uintptr(unsafe.Pointer(&buf[0])))
	return syscall.UTF16ToString(buf[:n])
}

func primary(t *testing.T) Monitor {
	t.Helper()
	mons, err := Monitors()
	if err != nil {
		t.Fatal(err)
	}
	m, ok := Pick(mons, "")
	if !ok {
		t.Fatal("no display")
	}
	return m
}

// gesture plans g on the primary display with a frame the display's own size
// (so a point is a pixel from its corner) and sends it.
func gesture(t *testing.T, mon Monitor, method string, params map[string]any) {
	t.Helper()
	ev, err := Plan(Gesture{Method: method, Params: params}, Points{W: float64(mon.Rect.W), H: float64(mon.Rect.H)}, mon)
	if err != nil {
		t.Fatal(err)
	}
	if err := Send(ev); err != nil {
		t.Fatalf("%s: %v", method, err)
	}
}

// MARK: read-only

func TestTheMonitorsAreTheDesktop(t *testing.T) {
	mons, err := Monitors()
	if err != nil || len(mons) == 0 {
		t.Fatalf("no displays: %v", err)
	}
	primaries := 0
	var rects []Rect
	for _, m := range mons {
		if m.Primary {
			primaries++
			if m.Rect.X != 0 || m.Rect.Y != 0 {
				t.Errorf("the primary is not at 0, 0: %+v", m)
			}
		}
		if m.Rect.W < 1 || m.Rect.H < 1 || m.ID == "" {
			t.Errorf("a display with no size or name: %+v", m)
		}
		rects = append(rects, m.Rect)
	}
	if primaries != 1 {
		t.Errorf("%d primary displays", primaries)
	}
	if b, v := Bound(rects), virtualScreen(); b != v {
		t.Errorf("the displays make %+v, the virtual screen is %+v", b, v)
	}
	t.Logf("displays %+v", mons)
}

func TestTheSessionIsTheUsers(t *testing.T) {
	st, err := Session()
	if err != nil {
		t.Fatal(err)
	}
	if st.Locked || st.Desktop != "Default" {
		t.Errorf("the input desktop is %+v", st)
	}
}

func TestThisProcessKnowsItsLevel(t *testing.T) {
	level, err := Integrity()
	if err != nil || level < IntegrityMedium {
		t.Fatalf("integrity %#x: %v", level, err)
	}
	t.Logf("integrity %#x", level)
	for sid, want := range map[string]uint32{"S-1-16-8192": IntegrityMedium, "S-1-16-12288": IntegrityHigh, "S-1-16-16384": 0x4000} {
		if got, err := ridOf(sid); err != nil || got != want {
			t.Errorf("%s: %#x %v", sid, got, err)
		}
	}
	if _, err := ridOf("S-1-5-32-544"); err == nil {
		t.Error("a group is no integrity label")
	}
}

// MARK: live

func TestAPictureIsOfWhatIsOnTheScreen(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 80, Y: mon.Rect.Y + 80, W: 240, H: 160}, 0x0056A412, false) // BGR: rgb(0x12, 0xA4, 0x56)
	r := w.rect()
	img, err := Capture(r)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := img.RGBAAt(r.W/2, r.H/2), (color.RGBA{0x12, 0xA4, 0x56, 0xff}); got != want {
		t.Errorf("the window's middle is %v, it was painted %v", got, want)
	}
	whole, err := Capture(mon.Rect)
	if err != nil {
		t.Fatal(err)
	}
	shot(t, "1-the-display-with-a-painted-window", whole)
	if b := whole.Bounds(); b.Dx() != mon.Rect.W || b.Dy() != mon.Rect.H {
		t.Errorf("the display's picture is %v, the display %+v", b, mon.Rect)
	}
	if got := whole.RGBAAt(r.X-mon.Rect.X+r.W/2, r.Y-mon.Rect.Y+r.H/2); got != (color.RGBA{0x12, 0xA4, 0x56, 0xff}) {
		t.Errorf("in the whole display the window is %v", got)
	}
}

func TestTheNormalizedPointIsThePixel(t *testing.T) {
	live(t)
	mons, err := Monitors()
	if err != nil {
		t.Fatal(err)
	}
	virt := virtualScreen()
	for _, m := range mons {
		r := m.Rect
		for _, p := range [][2]int{{r.X, r.Y}, {r.X + r.W - 1, r.Y + r.H - 1}, {r.X + r.W/2, r.Y + r.H/3}, {r.X + 7, r.Y + r.H - 13}} {
			// SendInput's own absolute move, without the pin Send adds.
			ax, ay := Absolute(p[0], p[1], virt)
			in := []input{mouse(mouseInput{Dx: ax, Dy: ay, Flags: mouseMove | mouseAbsolute | mouseVirtual})}
			procSendInput.Call(1, uintptr(unsafe.Pointer(&in[0])), unsafe.Sizeof(input{}))
			time.Sleep(60 * time.Millisecond)
			if x, y := Cursor(); x != p[0] || y != p[1] {
				t.Errorf("%+v: %d,%d (normalized %d,%d) landed on %d,%d", virt, p[0], p[1], ax, ay, x, y)
			}
		}
	}
}

func TestATapLandsWhereThePictureSays(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 120, Y: mon.Rect.Y + 120, W: 300, H: 200}, 0x00303030, false)
	r := w.rect()
	gesture(t, mon, "input.tap", map[string]any{"x": float64(r.X - mon.Rect.X + 100), "y": float64(r.Y - mon.Rect.Y + 50)})
	down := w.await(t, "the press", func(s seen) bool { return s.msg == wmLButtonDown })
	if x, y := down.client(); x != 100 || y != 50 {
		t.Errorf("pressed at %d,%d in the window, not 100,50", x, y)
	}
	w.await(t, "the release", func(s seen) bool { return s.msg == wmLButtonUp })
	if x, y := Cursor(); x != r.X+100 || y != r.Y+50 {
		t.Errorf("the pointer is at %d,%d", x, y)
	}
	// The same point in a frame half the display's size.
	ev, err := Plan(Gesture{Method: "input.tap", Params: map[string]any{"x": float64(r.X-mon.Rect.X+200) / 2, "y": float64(r.Y-mon.Rect.Y+100) / 2}}, Points{W: float64(mon.Rect.W) / 2, H: float64(mon.Rect.H) / 2}, mon)
	if err != nil {
		t.Fatal(err)
	}
	if err := Send(ev); err != nil {
		t.Fatal(err)
	}
	if x, y := w.await(t, "the second press", func(s seen) bool { return s.msg == wmLButtonDown }).client(); abs(x-200) > 1 || abs(y-100) > 1 {
		t.Errorf("a half-size frame's point pressed at %d,%d, not 200,100", x, y)
	}
	if err := ForegroundMayDrive(); err != nil {
		t.Errorf("this process's own window may not be driven: %v", err)
	}
	if err := WindowFromPointMayDrive(r.X+5, r.Y+5); err != nil {
		t.Errorf("the window under the point may not be driven: %v", err)
	}
}

func TestTextArrivesAsTyped(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 160, Y: mon.Rect.Y + 140, W: 420, H: 180}, 0x00FFFFFF, true)
	r := w.rect()
	// Into the edit control first: the press gives it the keyboard.
	gesture(t, mon, "input.tap", map[string]any{"x": float64(r.X - mon.Rect.X + 40), "y": float64(r.Y - mon.Rect.Y + 40)})
	time.Sleep(200 * time.Millisecond)
	const typed = "Hé 世界 😀\nok"
	gesture(t, mon, "input.type", map[string]any{"text": typed})
	want := "Hé 世界 😀\r\nok"
	waitText(t, w, want)
	// A named key: the vocabulary's delete is backspace.
	gesture(t, mon, "input.key", map[string]any{"name": "delete"})
	waitText(t, w, "Hé 世界 😀\r\no")
	// A paste is typed too.
	gesture(t, mon, "input.paste", map[string]any{"text": "κ"})
	waitText(t, w, "Hé 世界 😀\r\noκ")
	if img, err := Capture(r); err == nil {
		shot(t, "2-typed-into-an-edit", img)
	}
}

func waitText(t *testing.T, w *window, want string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	got := ""
	for time.Now().Before(deadline) {
		if got = w.text(); got == want {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("the edit control holds %q, not %q", got, want)
}

func TestAShortcutHoldsCtrlAndAnArrowIsExtended(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 200, Y: mon.Rect.Y + 160, W: 260, H: 160}, 0x00804020, false)
	r := w.rect()
	gesture(t, mon, "input.tap", map[string]any{"x": float64(r.X - mon.Rect.X + 30), "y": float64(r.Y - mon.Rect.Y + 30)})
	time.Sleep(150 * time.Millisecond)
	gesture(t, mon, "input.key", map[string]any{"name": "c", "mods": "cmd"})
	if k := w.await(t, "C", func(s seen) bool { return s.msg == wmKeyDown && s.wparam == 'C' }); !k.ctrl {
		t.Error("C came without Ctrl held")
	}
	w.await(t, "Ctrl let go", func(s seen) bool { return s.msg == wmKeyUp && s.wparam == vkControl })
	gesture(t, mon, "input.key", map[string]any{"name": "up"})
	if k := w.await(t, "up", func(s seen) bool { return s.msg == wmKeyDown && s.wparam == 0x26 }); k.lparam&(1<<24) == 0 || k.ctrl {
		t.Errorf("the arrow came as %#x, ctrl %v", k.lparam, k.ctrl)
	}
}

func TestTheWheelTurnsAsThePageMeantIt(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 240, Y: mon.Rect.Y + 180, W: 260, H: 200}, 0x00205080, false)
	r := w.rect()
	x, y := float64(r.X-mon.Rect.X+130), float64(r.Y-mon.Rect.Y+100)
	gesture(t, mon, "input.tap", map[string]any{"x": x, "y": y})
	time.Sleep(150 * time.Millisecond)
	gesture(t, mon, "input.scroll", map[string]any{"x": x, "y": y, "dx": 0.0, "dy": 100.0})
	if d := int16(w.await(t, "the wheel", func(s seen) bool { return s.msg == wmMouseWheel }).wparam >> 16); d != -240 {
		t.Errorf("100 px down the page turned the wheel %d", d)
	}
	gesture(t, mon, "input.scroll", map[string]any{"x": x, "y": y, "dx": 50.0, "dy": 0.0})
	if d := int16(w.await(t, "the tilt", func(s seen) bool { return s.msg == wmMouseHWheel }).wparam >> 16); d != 120 {
		t.Errorf("50 px right tilted the wheel %d", d)
	}
}

func TestASwipeDrags(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 100, Y: mon.Rect.Y + 300, W: 400, H: 160}, 0x00406040, false)
	r := w.rect()
	ox, oy := float64(r.X-mon.Rect.X), float64(r.Y-mon.Rect.Y)
	gesture(t, mon, "input.swipe", map[string]any{"x1": ox + 80, "y1": oy + 80, "x2": ox + 320, "y2": oy + 80, "seconds": 0.2})
	if x, y := w.await(t, "the press", func(s seen) bool { return s.msg == wmLButtonDown }).client(); x != 80 || y != 80 {
		t.Errorf("pressed at %d,%d", x, y)
	}
	w.await(t, "a move held down", func(s seen) bool { return s.msg == wmMouseMove })
	if x, y := w.await(t, "the release", func(s seen) bool { return s.msg == wmLButtonUp }).client(); x != 320 || y != 80 {
		t.Errorf("let go at %d,%d", x, y)
	}
}

// shot keeps a picture for a person to look at (COOKREW_DESK_SHOTS: the CI
// job's artifacts). Nothing is asserted on it.
func shot(t *testing.T, name string, img image.Image) {
	t.Helper()
	dir := os.Getenv("COOKREW_DESK_SHOTS")
	if dir == "" || img == nil {
		return
	}
	f, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Logf("the picture %s was not kept: %v", name, err)
		return
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Logf("the picture %s was not kept: %v", name, err)
	}
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
