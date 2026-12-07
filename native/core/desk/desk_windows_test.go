//go:build windows && (amd64 || arm64)

package desk

import (
	"bytes"
	"image/color"
	"image/jpeg"
	"os"
	"testing"
	"time"
	"unsafe"

	"github.com/cookrew/cookrew-app/native/core/desk/desktest"
)

// THE DESK ON A REAL WINDOWS DESKTOP (the runner's): windows of this test's
// own (desktest), put up where it chooses, pictured and driven as a phone would.
//
// The read-only checks run wherever the tests run. The ones that move the
// pointer and type (live) run only with COOKREW_DESK_LIVE=1, alone on a desktop
// (W5's own CI job, .github/workflows/native-windows-desk.yml): never beside
// other tests that use the screen, never on somebody's own PC under their hands.
// With COOKREW_DESK_SHOTS set they keep pictures there for a person to look at.

func TestMain(m *testing.M) {
	// What the app does as it starts (MyGo): every coordinate a physical pixel.
	desktest.PerMonitorAware()
	os.Exit(m.Run())
}

func live(t *testing.T) {
	t.Helper()
	desktest.Live(t)
	if st, err := Session(); err != nil || st.Locked {
		t.Fatalf("the desktop is not the user's: %+v %v", st, err)
	}
}

// open puts up a test window at r (desktest.Open).
func open(t *testing.T, r Rect, bgr uint32, edit bool) *desktest.Window {
	t.Helper()
	return desktest.Open(t, r.X, r.Y, r.W, r.H, bgr, edit)
}

// rectOf is where a test window is.
func rectOf(w *desktest.Window) Rect {
	x, y, width, height := w.Rect()
	return Rect{X: x, Y: y, W: width, H: height}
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
	r := rectOf(w)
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
	desktest.Keep(t, "1-the-display-with-a-painted-window", whole)
	if b := whole.Bounds(); b.Dx() != mon.Rect.W || b.Dy() != mon.Rect.H {
		t.Errorf("the display's picture is %v, the display %+v", b, mon.Rect)
	}
	if got := whole.RGBAAt(r.X-mon.Rect.X+r.W/2, r.Y-mon.Rect.Y+r.H/2); got != (color.RGBA{0x12, 0xA4, 0x56, 0xff}) {
		t.Errorf("in the whole display the window is %v", got)
	}
	// The cast's frame of it: the desk's own JPEG, fitted.
	s, err := Shoot(mon.Rect, mon.Rect.W/2)
	if err != nil || s.W != mon.Rect.W/2 || len(s.JPEG) == 0 {
		t.Errorf("a frame at half size: %dx%d, %d bytes, %v", s.W, s.H, len(s.JPEG), err)
	}
}

// The cast's pictures as the app takes them (shell.DeskFrames): one per
// display, matched to its monitor by id; a display with no monitor has none.
func TestEachDisplaysPictureIsItsMonitors(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 60, Y: mon.Rect.Y + 200, W: 200, H: 120}, 0x00C03070, false) // rgb(0x70, 0x30, 0xC0)
	r := rectOf(w)
	pics, err := Pictures([]string{mon.ID, "no-such-display"}, 4096)
	if err != nil {
		t.Fatal(err)
	}
	if len(pics) != 2 || pics[0].Display != mon.ID || pics[1].Display != "no-such-display" {
		t.Fatalf("the pictures are not the displays asked for, in order: %+v", pics)
	}
	if pics[1].JPEG != nil {
		t.Error("a display with no monitor was pictured")
	}
	p := pics[0]
	if p.W != mon.Rect.W || p.H != mon.Rect.H {
		t.Fatalf("the display's picture is %dx%d, the monitor %+v", p.W, p.H, mon.Rect)
	}
	img, err := jpeg.Decode(bytes.NewReader(p.JPEG))
	if err != nil {
		t.Fatal(err)
	}
	desktest.Keep(t, "1b-the-casts-picture-of-the-display", img)
	if c := img.At(r.X-mon.Rect.X+r.W/2, r.Y-mon.Rect.Y+r.H/2); !desktest.Near(c, color.RGBA{0x70, 0x30, 0xC0, 0xff}, 24) {
		t.Errorf("in the display's picture the window is %v", c)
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
	r := rectOf(w)
	gesture(t, mon, "input.tap", map[string]any{"x": float64(r.X - mon.Rect.X + 100), "y": float64(r.Y - mon.Rect.Y + 50)})
	down := w.Await(t, "the press", func(h desktest.Heard) bool { return h.Msg == desktest.LButtonDown })
	if x, y := down.Client(); x != 100 || y != 50 {
		t.Errorf("pressed at %d,%d in the window, not 100,50", x, y)
	}
	w.Await(t, "the release", func(h desktest.Heard) bool { return h.Msg == desktest.LButtonUp })
	if x, y := Cursor(); x != r.X+100 || y != r.Y+50 {
		t.Errorf("the pointer is at %d,%d", x, y)
	}
	// The same point in a frame half the display's size, through Perform as the app does it.
	half := Points{W: float64(mon.Rect.W) / 2, H: float64(mon.Rect.H) / 2}
	if err := Perform(mon.ID, half, Gesture{Method: "input.tap", Params: map[string]any{"x": float64(r.X-mon.Rect.X+200) / 2, "y": float64(r.Y-mon.Rect.Y+100) / 2}}); err != nil {
		t.Fatal(err)
	}
	if x, y := w.Await(t, "the second press", func(h desktest.Heard) bool { return h.Msg == desktest.LButtonDown }).Client(); abs(x-200) > 1 || abs(y-100) > 1 {
		t.Errorf("a half-size frame's point pressed at %d,%d, not 200,100", x, y)
	}
	if err := Perform("no-such-display", half, Gesture{Method: "input.tap", Params: map[string]any{"x": 1.0, "y": 1.0}}); err == nil {
		t.Error("a display that is not there was driven")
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
	r := rectOf(w)
	// Into the edit control first: the press gives it the keyboard.
	gesture(t, mon, "input.tap", map[string]any{"x": float64(r.X - mon.Rect.X + 40), "y": float64(r.Y - mon.Rect.Y + 40)})
	time.Sleep(200 * time.Millisecond)
	const typed = "Hé 世界 😀\nok"
	gesture(t, mon, "input.type", map[string]any{"text": typed})
	w.WaitText(t, "Hé 世界 😀\r\nok")
	// A named key: the vocabulary's delete is backspace.
	gesture(t, mon, "input.key", map[string]any{"name": "delete"})
	w.WaitText(t, "Hé 世界 😀\r\no")
	// A paste is typed too.
	gesture(t, mon, "input.paste", map[string]any{"text": "κ"})
	w.WaitText(t, "Hé 世界 😀\r\noκ")
	if img, err := Capture(r); err == nil {
		desktest.Keep(t, "2-typed-into-an-edit", img)
	}
}

func TestAShortcutHoldsCtrlAndAnArrowIsExtended(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 200, Y: mon.Rect.Y + 160, W: 260, H: 160}, 0x00804020, false)
	r := rectOf(w)
	gesture(t, mon, "input.tap", map[string]any{"x": float64(r.X - mon.Rect.X + 30), "y": float64(r.Y - mon.Rect.Y + 30)})
	time.Sleep(150 * time.Millisecond)
	gesture(t, mon, "input.key", map[string]any{"name": "c", "mods": "cmd"})
	if k := w.Await(t, "C", func(h desktest.Heard) bool { return h.Msg == desktest.KeyDown && h.WParam == 'C' }); !k.Ctrl {
		t.Error("C came without Ctrl held")
	}
	w.Await(t, "Ctrl let go", func(h desktest.Heard) bool { return h.Msg == desktest.KeyUp && h.WParam == desktest.VKControl })
	gesture(t, mon, "input.key", map[string]any{"name": "up"})
	if k := w.Await(t, "up", func(h desktest.Heard) bool { return h.Msg == desktest.KeyDown && h.WParam == desktest.VKUp }); k.LParam&(1<<24) == 0 || k.Ctrl {
		t.Errorf("the arrow came as %#x, ctrl %v", k.LParam, k.Ctrl)
	}
}

func TestTheWheelTurnsAsThePageMeantIt(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 240, Y: mon.Rect.Y + 180, W: 260, H: 200}, 0x00205080, false)
	r := rectOf(w)
	x, y := float64(r.X-mon.Rect.X+130), float64(r.Y-mon.Rect.Y+100)
	gesture(t, mon, "input.tap", map[string]any{"x": x, "y": y})
	time.Sleep(150 * time.Millisecond)
	gesture(t, mon, "input.scroll", map[string]any{"x": x, "y": y, "dx": 0.0, "dy": 100.0})
	if d := w.Await(t, "the wheel", func(h desktest.Heard) bool { return h.Msg == desktest.MouseWheel }).Wheel(); d != -240 {
		t.Errorf("100 px down the page turned the wheel %d", d)
	}
	gesture(t, mon, "input.scroll", map[string]any{"x": x, "y": y, "dx": 50.0, "dy": 0.0})
	if d := w.Await(t, "the tilt", func(h desktest.Heard) bool { return h.Msg == desktest.MouseHWheel }).Wheel(); d != 120 {
		t.Errorf("50 px right tilted the wheel %d", d)
	}
}

func TestASwipeDrags(t *testing.T) {
	live(t)
	mon := primary(t)
	w := open(t, Rect{X: mon.Rect.X + 100, Y: mon.Rect.Y + 300, W: 400, H: 160}, 0x00406040, false)
	r := rectOf(w)
	ox, oy := float64(r.X-mon.Rect.X), float64(r.Y-mon.Rect.Y)
	gesture(t, mon, "input.swipe", map[string]any{"x1": ox + 80, "y1": oy + 80, "x2": ox + 320, "y2": oy + 80, "seconds": 0.2})
	if x, y := w.Await(t, "the press", func(h desktest.Heard) bool { return h.Msg == desktest.LButtonDown }).Client(); x != 80 || y != 80 {
		t.Errorf("pressed at %d,%d", x, y)
	}
	w.Await(t, "a move held down", func(h desktest.Heard) bool { return h.Msg == desktest.MouseMove })
	if x, y := w.Await(t, "the release", func(h desktest.Heard) bool { return h.Msg == desktest.LButtonUp }).Client(); x != 320 || y != 80 {
		t.Errorf("let go at %d,%d", x, y)
	}
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
