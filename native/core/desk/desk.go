// Package desk is this machine's own screen and hand, for remote desktop on
// Windows (W5): the monitors in physical pixels, a picture of any part of
// them, and input that arrives as if it were clicked and typed there.
//
// The daemon speaks one closed gesture vocabulary to every pixel device
// (src/main/vphone-input.ts): a tap, a swipe, a scroll, a named key or a
// shortcut, typed or pasted text, each in the points of the last frame the
// viewer was shown. Plan maps one gesture onto one monitor, purely, the way
// the Linux hand maps it for xdotool (src/main/linux-input.ts · xdotoolCalls):
// a point is a ratio of the frame, laid on the monitor and kept inside it.
// Send (desk_windows.go) hands the events to the system (SendInput).
//
// Elsewhere there is nothing here: a Mac's hand is the daemon's own osascript
// helper (mac-bridge.ts) and its pictures are screencapture's (shell_screen.go).
package desk

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf16"
)

// ErrUnsupported is every answer on a platform with no desk of its own.
var ErrUnsupported = errors.New("desk: this platform has no screen or hand here")

// Rect is an area of the screen in physical pixels, in the virtual desktop's
// coordinates (the primary monitor's top-left is 0, 0).
type Rect struct{ X, Y, W, H int }

// Monitor is one display, as the system lays it out in pixels.
type Monitor struct {
	// ID is the monitor's handle in decimal: the id MyGo's Screen.Displays
	// gives the same display on Windows (an HMONITOR), so a frame's display
	// and the monitor it was of are matched by it.
	ID      string
	Rect    Rect
	Primary bool
}

// Points is the size of the frame a gesture's points are in.
type Points struct{ W, H float64 }

// Gesture is one of the daemon's gestures (vphone-input.ts · VphoneCall).
type Gesture struct {
	Method string
	Params map[string]any
}

// Kind is what an Event does.
type Kind int

const (
	// Move puts the pointer at X, Y.
	Move Kind = iota
	// Down and Up press and release Button.
	Down
	Up
	// Wheel turns the wheel by Delta (positive is away from the user, as
	// Windows counts it: up); HWheel tilts it (positive is right).
	Wheel
	HWheel
	// Key presses (or, Up, releases) the virtual key VK.
	Key
	// Unit types one UTF-16 unit, with no key behind it.
	Unit
	// Wait holds the hand for Wait: a drag's steps, a breath between pieces of text.
	Wait
)

// Event is one thing the hand does.
type Event struct {
	Kind     Kind
	X, Y     int
	Button   int
	Delta    int
	VK       uint16
	Unit     uint16
	Up       bool
	Extended bool
	Wait     time.Duration
}

// The vocabulary's limits, the Linux hand's (linux-input.ts), so a gesture
// means the same on every machine.
const (
	// ScrollStepPx is about one notch of a mouse wheel in a browser's pixels.
	ScrollStepPx = 50
	// MaxScrollClicks is the most notches one wheel event becomes.
	MaxScrollClicks = 20
	// MaxTypeChars is more than a person pastes into a screen at once.
	MaxTypeChars = 4000
	// WheelDelta is one notch, as Windows counts it.
	WheelDelta = 120

	dragSteps     = 8
	dragMin       = 50 * time.Millisecond
	dragMax       = 2 * time.Second
	dragSettle    = 50 * time.Millisecond
	typeBatch     = 16
	typeBreath    = 5 * time.Millisecond
	buttonLeft    = 0
	buttonRight   = 1
	virtualReturn = 0x0D
	virtualTab    = 0x09
	virtualShift  = 0x10
	virtualCtrl   = 0x11
	virtualAlt    = 0x12
)

// keys are the vocabulary's named keys (vphone-input.ts · KEY_NAMES), as
// Windows' virtual keys; extended says the key sits off the main block, which
// SendInput has to be told (the arrows, which share scan codes with the keypad).
var keys = map[string]struct {
	vk       uint16
	extended bool
}{
	"return":        {0x0D, false},
	"delete":        {0x08, false}, // a Mac's delete is backspace
	"tab":           {0x09, false},
	"escape":        {0x1B, false},
	"space":         {0x20, false},
	"up":            {0x26, true},
	"down":          {0x28, true},
	"left":          {0x25, true},
	"right":         {0x27, true},
	"home":          {0x24, true},
	"end":           {0x23, true},
	"pageup":        {0x21, true},
	"pagedown":      {0x22, true},
	"forwarddelete": {0x2E, true},
}

// signs are the keys a shortcut's sign is on: Windows' virtual keys of a US keyboard. On another
// layout the brackets, the slashes and the quotes sit elsewhere; the comma, the period, the minus
// and the plus are the same key on every one.
var signs = map[string]uint16{
	",": 0xBC, ".": 0xBE, "-": 0xBD, "=": 0xBB, "/": 0xBF, ";": 0xBA, "'": 0xDE, "[": 0xDB, "]": 0xDD, "\\": 0xDC, "`": 0xC0,
}

// KeyOf is the virtual key a name of the vocabulary presses: a named key, or a
// letter, digit or sign (the keys a shortcut is made of). ok is false for anything else.
func KeyOf(name string) (vk uint16, extended, ok bool) {
	if k, found := keys[name]; found {
		return k.vk, k.extended, true
	}
	if sign, found := signs[name]; found {
		return sign, false, true
	}
	if len(name) == 1 {
		c := name[0]
		switch {
		case c >= 'a' && c <= 'z':
			return uint16(c - 'a' + 'A'), false, true
		case c >= '0' && c <= '9':
			return uint16(c), false, true
		}
	}
	return 0, false, false
}

// modifiersOf is a gesture's modifiers ("ctrl+shift") as the keys held for it, the innermost first.
// The viewer's shortcut modifier is ⌘ on a Mac and Ctrl here: the same shortcut either way.
func modifiersOf(said string) []uint16 {
	held := strings.Split(said, "+")
	var out []uint16
	if slices.Contains(held, "shift") {
		out = append(out, virtualShift)
	}
	if slices.Contains(held, "alt") {
		out = append(out, virtualAlt)
	}
	if slices.Contains(held, "cmd") || slices.Contains(held, "ctrl") {
		out = append(out, virtualCtrl)
	}
	return out
}

// finite is a number off the wire, or 0 for anything that is not one.
func finite(v any) float64 {
	var f float64
	switch n := v.(type) {
	case float64:
		f = n
	case float32:
		f = float64(n)
	case int:
		f = float64(n)
	case int64:
		f = float64(n)
	case string:
		if _, err := fmt.Sscan(n, &f); err != nil {
			return 0
		}
	default:
		return 0
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0
	}
	return f
}

// axis is one coordinate: the ratio along the frame, laid on the monitor and
// kept inside it (linux-input.ts · axis).
func axis(v any, size float64, origin, span int) int {
	ratio := 0.0
	if size > 0 {
		ratio = math.Min(math.Max(finite(v)/size, 0), 1)
	}
	return origin + min(span-1, max(0, int(math.Floor(ratio*float64(span)))))
}

func at(frame Points, mon Monitor, x, y any) (int, int) {
	return axis(x, frame.W, mon.Rect.X, mon.Rect.W), axis(y, frame.H, mon.Rect.Y, mon.Rect.H)
}

// notches is a browser's wheel pixels as Windows' wheel units: one notch per
// ScrollStepPx, at most MaxScrollClicks of them, fractions kept (Windows takes
// a fine wheel, and an app adds it up to its own notches).
func notches(px float64) int {
	d := int(math.Round(px * WheelDelta / ScrollStepPx))
	limit := MaxScrollClicks * WheelDelta
	return min(limit, max(-limit, d))
}

// Plan maps one gesture, in frame's points, onto mon: what the hand does, in order.
func Plan(g Gesture, frame Points, mon Monitor) ([]Event, error) {
	if mon.Rect.W < 1 || mon.Rect.H < 1 {
		return nil, errors.New("desk: the display has no size")
	}
	p := g.Params
	switch g.Method {
	case "input.tap":
		x, y := at(frame, mon, p["x"], p["y"])
		button := buttonLeft
		if p["button"] == "right" {
			button = buttonRight
		}
		return []Event{{Kind: Move, X: x, Y: y}, {Kind: Down, Button: button}, {Kind: Up, Button: button}}, nil
	case "input.swipe":
		return drag(frame, mon, p), nil
	case "input.scroll":
		x, y := at(frame, mon, p["x"], p["y"])
		out := []Event{{Kind: Move, X: x, Y: y}}
		// A browser's dy is down the page; Windows turns the wheel up for positive.
		if d := notches(-finite(p["dy"])); d != 0 {
			out = append(out, Event{Kind: Wheel, Delta: d})
		}
		if d := notches(finite(p["dx"])); d != 0 {
			out = append(out, Event{Kind: HWheel, Delta: d})
		}
		return out, nil
	case "input.key":
		name, _ := p["name"].(string)
		vk, extended, ok := KeyOf(name)
		if !ok {
			return nil, fmt.Errorf("no '%s' key on this PC", name)
		}
		press := []Event{{Kind: Key, VK: vk, Extended: extended}, {Kind: Key, VK: vk, Extended: extended, Up: true}}
		said, _ := p["mods"].(string)
		for _, mod := range modifiersOf(said) {
			press = append(append([]Event{{Kind: Key, VK: mod}}, press...), Event{Kind: Key, VK: mod, Up: true})
		}
		return press, nil
	case "input.type", "input.paste":
		text, _ := p["text"].(string)
		return Type(text)
	}
	return nil, fmt.Errorf("desk: no gesture %q", g.Method)
}

// drag is a press at the start, the way there in steps over the swipe's time,
// and a release (linux-input.ts · drag).
func drag(frame Points, mon Monitor, p map[string]any) []Event {
	x1, y1 := at(frame, mon, p["x1"], p["y1"])
	span := time.Duration(finite(p["seconds"]) * float64(time.Second))
	span = min(max(span, dragMin), dragMax)
	fromX, fromY := finite(p["x1"]), finite(p["y1"])
	toX, toY := finite(p["x2"]), finite(p["y2"])
	out := []Event{{Kind: Move, X: x1, Y: y1}, {Kind: Down, Button: buttonLeft}}
	for i := 1; i <= dragSteps; i++ {
		t := float64(i) / dragSteps
		x, y := at(frame, mon, fromX+(toX-fromX)*t, fromY+(toY-fromY)*t)
		out = append(out, Event{Kind: Wait, Wait: span / dragSteps}, Event{Kind: Move, X: x, Y: y})
	}
	return append(out, Event{Kind: Wait, Wait: dragSettle}, Event{Kind: Up, Button: buttonLeft})
}

// Type is text as the hand types it: each UTF-16 unit as its own key event
// (KEYEVENTF_UNICODE), so any language arrives without a keyboard layout for
// it; a line break and a tab as the keys that make them, which an app reads as
// keys; a breath every few characters, so a slow app keeps up.
func Type(text string) ([]Event, error) {
	if n := len([]rune(text)); n > MaxTypeChars {
		return nil, fmt.Errorf("That is too long to type here: %d characters, and at most %d go at once", n, MaxTypeChars)
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	var out []Event
	typed := 0
	key := func(vk uint16) {
		out = append(out, Event{Kind: Key, VK: vk}, Event{Kind: Key, VK: vk, Up: true})
	}
	for _, r := range text {
		switch r {
		case '\n', '\r':
			key(virtualReturn)
		case '\t':
			key(virtualTab)
		default:
			for _, u := range utf16.Encode([]rune{r}) {
				out = append(out, Event{Kind: Unit, Unit: u}, Event{Kind: Unit, Unit: u, Up: true})
			}
		}
		if typed++; typed%typeBatch == 0 {
			out = append(out, Event{Kind: Wait, Wait: typeBreath})
		}
	}
	return out, nil
}

// Absolute is a pixel of the virtual desktop as SendInput's absolute
// coordinates: 0 to 65535 across virt (MOUSEEVENTF_VIRTUALDESK). Windows takes
// a normalized point back to the pixel floor(n × width / 65536), so the
// smallest n that lands on the pixel is its ceiling.
func Absolute(x, y int, virt Rect) (int32, int32) {
	norm := func(p, origin, span int) int32 {
		if span < 1 {
			return 0
		}
		d := min(max(p-origin, 0), span-1)
		return int32(min((d*65536+span-1)/span, 65535))
	}
	return norm(x, virt.X, virt.W), norm(y, virt.Y, virt.H)
}

// Bound is the smallest rect around rs: the virtual desktop, from its monitors.
func Bound(rs []Rect) Rect {
	if len(rs) == 0 {
		return Rect{}
	}
	left, top := rs[0].X, rs[0].Y
	right, bottom := rs[0].X+rs[0].W, rs[0].Y+rs[0].H
	for _, r := range rs[1:] {
		left, top = min(left, r.X), min(top, r.Y)
		right, bottom = max(right, r.X+r.W), max(bottom, r.Y+r.H)
	}
	return Rect{X: left, Y: top, W: right - left, H: bottom - top}
}

// Pick is the monitor a display id names; the primary (else the first) for "".
func Pick(mons []Monitor, id string) (Monitor, bool) {
	for _, m := range mons {
		if id != "" && m.ID == id {
			return m, true
		}
	}
	if id != "" {
		return Monitor{}, false
	}
	for _, m := range mons {
		if m.Primary {
			return m, true
		}
	}
	if len(mons) > 0 {
		return mons[0], true
	}
	return Monitor{}, false
}

// Box is an area in points (MyGo's DIPs), as the daemon's displays are given.
type Box struct{ X, Y, W, H float64 }

// Area is a rect in a display's points (MyGo's DIPs: dips is the display's
// own bounds there, scale its factor) as pixels on its monitor. A display's
// DIPs run from its top-left pixel in its own scale (mygo internal/windows ·
// dipSpace), so a point inside it is the monitor's corner plus its offset times
// the scale. The answer is cut to the monitor.
func Area(r, dips Box, scale float64, mon Monitor) (Rect, bool) {
	if scale <= 0 {
		scale = 1
	}
	px := func(v, origin float64, base int) int { return base + int(math.Round((v-origin)*scale)) }
	left, top := px(r.X, dips.X, mon.Rect.X), px(r.Y, dips.Y, mon.Rect.Y)
	right, bottom := px(r.X+r.W, dips.X, mon.Rect.X), px(r.Y+r.H, dips.Y, mon.Rect.Y)
	left, top = max(left, mon.Rect.X), max(top, mon.Rect.Y)
	right, bottom = min(right, mon.Rect.X+mon.Rect.W), min(bottom, mon.Rect.Y+mon.Rect.H)
	if right-left < 1 || bottom-top < 1 {
		return Rect{}, false
	}
	return Rect{X: left, Y: top, W: right - left, H: bottom - top}, true
}

// State is whether input can land now.
type State struct {
	// Locked: the input desktop is not the user's (the lock screen, a UAC
	// prompt, the sign-in screen); nothing sent would reach the user's windows.
	Locked bool
	// Desktop is the input desktop's name ("Default" when it is the user's).
	Desktop string
}
