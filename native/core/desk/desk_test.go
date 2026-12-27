package desk

import (
	"strings"
	"testing"
	"time"
)

// A monitor left of the primary: its origin is negative, as Windows lays one out.
var left = Monitor{ID: "65539", Rect: Rect{X: -1920, Y: 0, W: 1920, H: 1080}}

func TestTheVocabularysKeys(t *testing.T) {
	for name, want := range map[string]uint16{"return": 0x0D, "delete": 0x08, "tab": 0x09, "escape": 0x1B, "space": 0x20, "a": 'A', "z": 'Z', "c": 'C', "0": '0', "9": '9'} {
		vk, ext, ok := KeyOf(name)
		if !ok || vk != want || ext {
			t.Errorf("%q: %#x %v %v, want %#x", name, vk, ext, ok, want)
		}
	}
	for name, want := range map[string]uint16{"up": 0x26, "down": 0x28, "left": 0x25, "right": 0x27} {
		// The arrows share scan codes with the keypad: only the extended flag says which.
		if vk, ext, ok := KeyOf(name); !ok || vk != want || !ext {
			t.Errorf("%q: %#x extended %v", name, vk, ext)
		}
	}
	for _, name := range []string{"", "A", "f5", "enter", "ctrl", "aa", "é"} {
		if _, _, ok := KeyOf(name); ok {
			t.Errorf("%q is not in the vocabulary", name)
		}
	}
}

func TestAKeyIsPressedWithItsModifiersHeld(t *testing.T) {
	for _, c := range []struct {
		name, mods string
		vk         uint16
		held       []uint16 // the outermost first
	}{
		{"t", "shift+cmd", 0x54, []uint16{0x11, 0x10}},
		{"left", "ctrl+alt+shift", 0x25, []uint16{0x11, 0x12, 0x10}},
		{"tab", "shift", 0x09, []uint16{0x10}},
		{"z", "ctrl+cmd", 0x5A, []uint16{0x11}}, // the two shortcut keys are one here
		{"home", "", 0x24, nil},
		{",", "cmd", 0xBC, []uint16{0x11}},
		{"=", "shift+cmd", 0xBB, []uint16{0x11, 0x10}},
		{"\\", "ctrl", 0xDC, []uint16{0x11}},
		{"forwarddelete", "win+x", 0x2E, nil}, // not a modifier: nothing is held
	} {
		ev, err := Plan(Gesture{Method: "input.key", Params: map[string]any{"name": c.name, "mods": c.mods}}, Points{W: 1, H: 1}, left)
		if err != nil || len(ev) != 2+2*len(c.held) {
			t.Fatalf("%s+%s: %+v, %v", c.mods, c.name, ev, err)
		}
		for i, vk := range c.held {
			if down, up := ev[i], ev[len(ev)-1-i]; down.VK != vk || down.Up || up.VK != vk || !up.Up {
				t.Errorf("%s+%s holds %+v", c.mods, c.name, ev)
			}
		}
		if at := ev[len(c.held)]; at.VK != c.vk || at.Up {
			t.Errorf("%s+%s presses %+v", c.mods, c.name, ev)
		}
	}
}

func TestATapIsARatioOfTheFrameLaidOnTheMonitor(t *testing.T) {
	g := func(x, y any) Gesture { return Gesture{Method: "input.tap", Params: map[string]any{"x": x, "y": y}} }
	cases := []struct {
		x, y   any
		px, py int
	}{
		{500.0, 250.0, -960, 540},  // the middle
		{0.0, 0.0, -1920, 0},       // the corner
		{2000.0, -5.0, -1, 0},      // off the frame: kept on this monitor, not the one beside it
		{"250", "125", -1440, 270}, // a number as text
		{"x", nil, -1920, 0},       // not a number: 0
	}
	for _, c := range cases {
		ev, err := Plan(g(c.x, c.y), Points{W: 1000, H: 500}, left)
		if err != nil {
			t.Fatal(err)
		}
		want := []Event{{Kind: Move, X: c.px, Y: c.py}, {Kind: Down}, {Kind: Up}}
		if !same(ev, want) {
			t.Errorf("tap %v,%v: %+v, want %+v", c.x, c.y, ev, want)
		}
	}
	// The count a viewer's mouse gives a double click changes nothing: Windows counts two clicks by itself.
	counted := Gesture{Method: "input.tap", Params: map[string]any{"x": 500.0, "y": 250.0, "count": 2.0}}
	if ev, err := Plan(counted, Points{W: 1000, H: 500}, left); err != nil || !same(ev, []Event{{Kind: Move, X: -960, Y: 540}, {Kind: Down}, {Kind: Up}}) {
		t.Errorf("a counted tap: %+v, %v", ev, err)
	}
	right := Gesture{Method: "input.tap", Params: map[string]any{"x": 500.0, "y": 250.0, "button": "right"}}
	if ev, err := Plan(right, Points{W: 1000, H: 500}, left); err != nil || !same(ev, []Event{{Kind: Move, X: -960, Y: 540}, {Kind: Down, Button: 1}, {Kind: Up, Button: 1}}) {
		t.Errorf("a right click: %+v, %v", ev, err)
	}
	if _, err := Plan(g(1.0, 1.0), Points{W: 10, H: 10}, Monitor{}); err == nil {
		t.Error("a monitor with no size was driven")
	}
	if _, err := Plan(Gesture{Method: "input.click"}, Points{W: 10, H: 10}, left); err == nil {
		t.Error("a gesture outside the vocabulary was planned")
	}
}

func TestASwipeIsAPressTheWayThereAndARelease(t *testing.T) {
	plan := func(seconds float64) []Event {
		ev, err := Plan(Gesture{Method: "input.swipe", Params: map[string]any{"x1": 0.0, "y1": 0.0, "x2": 1000.0, "y2": 500.0, "seconds": seconds}}, Points{W: 1000, H: 500}, left)
		if err != nil {
			t.Fatal(err)
		}
		return ev
	}
	ev := plan(0.4)
	if ev[0] != (Event{Kind: Move, X: -1920, Y: 0}) || ev[1].Kind != Down || ev[len(ev)-1].Kind != Up {
		t.Fatalf("not a press, the way and a release: %+v", ev)
	}
	var waited time.Duration
	moves := 0
	for _, e := range ev[2 : len(ev)-1] {
		switch e.Kind {
		case Wait:
			waited += e.Wait
		case Move:
			moves++
		}
	}
	if moves != dragSteps || waited != 400*time.Millisecond+dragSettle {
		t.Errorf("%d steps over %v", moves, waited)
	}
	// The last step is at the end, kept on the monitor.
	if last := ev[len(ev)-3]; last != (Event{Kind: Move, X: -1, Y: 1079}) {
		t.Errorf("ends at %+v", last)
	}
	// The time is the vocabulary's: 50 ms to 2 s.
	for seconds, want := range map[float64]time.Duration{0: dragMin, 10: dragMax} {
		var got time.Duration
		for _, e := range plan(seconds) {
			if e.Kind == Wait {
				got += e.Wait
			}
		}
		if got != want+dragSettle {
			t.Errorf("%v s took %v", seconds, got)
		}
	}
}

func TestAScrollTurnsTheWheelAsAPageMeansIt(t *testing.T) {
	scroll := func(dx, dy float64) []Event {
		ev, err := Plan(Gesture{Method: "input.scroll", Params: map[string]any{"x": 500.0, "y": 250.0, "dx": dx, "dy": dy}}, Points{W: 1000, H: 500}, left)
		if err != nil {
			t.Fatal(err)
		}
		if ev[0] != (Event{Kind: Move, X: -960, Y: 540}) {
			t.Fatalf("not over the point: %+v", ev[0])
		}
		return ev[1:]
	}
	cases := []struct {
		dx, dy float64
		want   []Event
	}{
		// Down the page is the wheel turned towards the user: negative, one notch per 50 px.
		{0, 50, []Event{{Kind: Wheel, Delta: -120}}},
		{0, -125, []Event{{Kind: Wheel, Delta: 300}}},
		{0, 10, []Event{{Kind: Wheel, Delta: -24}}},
		{0, 1e6, []Event{{Kind: Wheel, Delta: -MaxScrollClicks * WheelDelta}}},
		{50, 0, []Event{{Kind: HWheel, Delta: 120}}},
		{-50, 50, []Event{{Kind: Wheel, Delta: -120}, {Kind: HWheel, Delta: -120}}},
		{0, 0, nil},
	}
	for _, c := range cases {
		if got := scroll(c.dx, c.dy); !same(got, c.want) {
			t.Errorf("%v,%v: %+v, want %+v", c.dx, c.dy, got, c.want)
		}
	}
}

func TestAShortcutIsCtrlHere(t *testing.T) {
	ev, err := Plan(Gesture{Method: "input.key", Params: map[string]any{"name": "c", "mods": "cmd"}}, Points{W: 1, H: 1}, left)
	if err != nil {
		t.Fatal(err)
	}
	want := []Event{{Kind: Key, VK: 0x11}, {Kind: Key, VK: 'C'}, {Kind: Key, VK: 'C', Up: true}, {Kind: Key, VK: 0x11, Up: true}}
	if !same(ev, want) {
		t.Errorf("%+v", ev)
	}
	ev, _ = Plan(Gesture{Method: "input.key", Params: map[string]any{"name": "left"}}, Points{W: 1, H: 1}, left)
	if !same(ev, []Event{{Kind: Key, VK: 0x25, Extended: true}, {Kind: Key, VK: 0x25, Extended: true, Up: true}}) {
		t.Errorf("left: %+v", ev)
	}
	if _, err := Plan(Gesture{Method: "input.key", Params: map[string]any{"name": "f5"}}, Points{W: 1, H: 1}, left); err == nil || err.Error() != "no 'f5' key on this PC" {
		t.Errorf("an unknown key: %v", err)
	}
}

func TestTextIsTypedUnitByUnit(t *testing.T) {
	ev, err := Type("a\r\nb\tc😀")
	if err != nil {
		t.Fatal(err)
	}
	unit := func(u uint16) []Event { return []Event{{Kind: Unit, Unit: u}, {Kind: Unit, Unit: u, Up: true}} }
	key := func(vk uint16) []Event { return []Event{{Kind: Key, VK: vk}, {Kind: Key, VK: vk, Up: true}} }
	var want []Event
	for _, part := range [][]Event{unit('a'), key(0x0D), unit('b'), key(0x09), unit('c'), unit(0xD83D), unit(0xDE00)} {
		want = append(want, part...)
	}
	if !same(ev, want) {
		t.Errorf("%+v", ev)
	}
	// A paste is typed the same way, and a long one breathes.
	ev, _ = Plan(Gesture{Method: "input.paste", Params: map[string]any{"text": strings.Repeat("字", 40)}}, Points{}, left)
	waits := 0
	for _, e := range ev {
		if e.Kind == Wait {
			waits++
		}
	}
	if len(ev) != 80+waits || waits != 40/typeBatch {
		t.Errorf("%d events, %d breaths", len(ev), waits)
	}
	if _, err := Type(strings.Repeat("あ", MaxTypeChars+1)); err == nil || !strings.Contains(err.Error(), "at most 4000 go at once") {
		t.Errorf("too long: %v", err)
	}
	if ev, err := Type(strings.Repeat("あ", MaxTypeChars)); err != nil || len(ev) < 2*MaxTypeChars {
		t.Errorf("the most there may be: %v", err)
	}
}

func TestAbsoluteLandsOnEveryPixel(t *testing.T) {
	// Windows takes a normalized point back to floor(n × width / 65536):
	// every pixel of a desktop up to 8K wide comes back as itself.
	for _, virt := range []Rect{{X: 0, Y: 0, W: 1024, H: 768}, {X: -1920, Y: -200, W: 3840, H: 1280}, {X: 0, Y: 0, W: 7680, H: 4320}, {X: -2560, Y: 0, W: 5121, H: 1441}} {
		for x := virt.X; x < virt.X+virt.W; x++ {
			nx, _ := Absolute(x, virt.Y, virt)
			if nx < 0 || nx > 65535 || virt.X+int(int64(nx)*int64(virt.W)/65536) != x {
				t.Fatalf("%+v: pixel %d is %d, which is pixel %d", virt, x, nx, virt.X+int(int64(nx)*int64(virt.W)/65536))
			}
		}
		_, ny := Absolute(virt.X, virt.Y+virt.H-1, virt)
		if virt.Y+int(int64(ny)*int64(virt.H)/65536) != virt.Y+virt.H-1 {
			t.Errorf("%+v: the last row is %d", virt, ny)
		}
		// Off the desktop is its edge.
		if nx, ny := Absolute(virt.X-50, virt.Y+virt.H+50, virt); nx != 0 || virt.Y+int(int64(ny)*int64(virt.H)/65536) != virt.Y+virt.H-1 {
			t.Errorf("%+v: off the desktop is %d,%d", virt, nx, ny)
		}
	}
}

func TestTheDesktopAndItsMonitors(t *testing.T) {
	primary := Monitor{ID: "65537", Rect: Rect{X: 0, Y: 0, W: 2560, H: 1440}, Primary: true}
	mons := []Monitor{left, primary}
	if b := Bound([]Rect{left.Rect, primary.Rect}); b != (Rect{X: -1920, Y: 0, W: 4480, H: 1440}) {
		t.Errorf("bound %+v", b)
	}
	if m, ok := Pick(mons, ""); !ok || m.ID != "65537" {
		t.Errorf("no id is the primary: %+v", m)
	}
	if m, ok := Pick(mons, "65539"); !ok || m.ID != "65539" {
		t.Errorf("by id: %+v", m)
	}
	if _, ok := Pick(mons, "1"); ok {
		t.Error("a display that is gone was picked")
	}
	if m, ok := Pick([]Monitor{left}, ""); !ok || m.ID != left.ID {
		t.Error("with no primary, the first")
	}
}

func TestAnAreaInPointsIsPixelsOnItsMonitor(t *testing.T) {
	// MyGo's DIPs: a 150% display left of a 100% primary starts at its
	// corner's pixel scaled by the smallest scale (internal/windows · dipSpace).
	mon := Monitor{Rect: Rect{X: -2880, Y: 0, W: 2880, H: 1620}}
	dips := Box{X: -2880, Y: 0, W: 1920, H: 1080}
	if r, ok := Area(dips, dips, 1.5, mon); !ok || r != mon.Rect {
		t.Errorf("the whole display: %+v", r)
	}
	if r, ok := Area(Box{X: -2880 + 100, Y: 50, W: 200, H: 100}, dips, 1.5, mon); !ok || r != (Rect{X: -2730, Y: 75, W: 300, H: 150}) {
		t.Errorf("a part: %+v", r)
	}
	// Cut to the monitor; nothing left of it is no area.
	if r, ok := Area(Box{X: -1000, Y: 1000, W: 500, H: 500}, dips, 1.5, mon); !ok || r != (Rect{X: -60, Y: 1500, W: 60, H: 120}) {
		t.Errorf("cut: %+v", r)
	}
	if _, ok := Area(Box{X: 10, Y: 10, W: 5, H: 5}, dips, 1.5, mon); ok {
		t.Error("an area off the display")
	}
}

func same(a, b []Event) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
