package app

import (
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE PHONE'S KEYBOARD ON A REMOTE PAGE (useRemoteKeyboard.ts, touch mode,
// with RemoteKeyBar.tsx over it): on a coarse pointer the frame carries ⧉
// (copy what the page has selected) and ⌨, which raises the device's
// keyboard into a hidden field. What lands in the field is turned into the
// browser's input types and forwarded as the cast's key / text / paste
// messages, and RemoteKeyBar stands over the keyboard with what was typed.
//
// Not carried over (yet): raising the keyboard by itself when the page's own
// field takes focus (the stream's field watch), the field's mode (the bar
// says "Typing into the page"), IME compositions sent as they are composed,
// and the copy's way back to this device's clipboard (⧉ and Copy send the
// page its Ctrl+C).

const (
	p3TypedMax    = 24   // useRemoteKeyboard.ts · TYPED_MAX
	p3TypedHoldMs = 1600 // · TYPED_HOLD_MS
	p3MaxTextMsg  = 4096 // browser-stream.ts · MAX_TEXT_MSG (UTF-16 units)
	p3Ctrl        = 2
)

// p3KbdPad is the field's seed (useRemoteKeyboard.ts · PAD): a Backspace
// always has something to delete, so it is seen.
var p3KbdPad = strings.Repeat(" ", 24)

// p3Keyboard is one cast's keyboard: open, the hidden field, the typed echo.
type p3Keyboard struct {
	open    bool
	field   string
	typed   string
	typedAt float64
}

// p3KeyMsg is browser-stream.ts · keyMsg: a key carries its text when it is
// one UTF-16 unit and no shortcut.
func p3KeyMsg(key, code string, mods int) map[string]any {
	m := map[string]any{"t": "key", "key": key, "code": code}
	if jsLen(key) == 1 && mods&(2|4) == 0 {
		m["text"] = key
	}
	if mods != 0 {
		m["mods"] = mods
	}
	return m
}

// p3KeyMsgsForInput is useRemoteKeyboard.ts · keyMsgsForInput: one input
// event as the messages the page gets; an input type it does not know
// forwards nothing.
func p3KeyMsgsForInput(inputType string, data *string) []map[string]any {
	d := ""
	if data != nil {
		d = *data
	}
	text := func(t string) []map[string]any {
		if t == "" {
			return nil
		}
		return []map[string]any{{"t": "text", "text": clipUTF16(t, p3MaxTextMsg)}}
	}
	switch inputType {
	case "insertText":
		if d == "" {
			return nil
		}
		if jsLen(d) == 1 {
			return []map[string]any{p3KeyMsg(d, "", 0)}
		}
		return text(d)
	case "insertFromPaste", "insertFromDrop":
		if d == "" {
			return nil
		}
		return []map[string]any{{"t": "paste", "text": clipUTF16(d, p3MaxTextMsg)}}
	case "insertReplacementText":
		return text(d)
	case "insertLineBreak", "insertParagraph":
		return []map[string]any{p3KeyMsg("Enter", "Enter", 0)}
	case "deleteContentBackward", "deleteWordBackward":
		return []map[string]any{p3KeyMsg("Backspace", "Backspace", 0)}
	case "deleteContentForward", "deleteWordForward":
		return []map[string]any{p3KeyMsg("Delete", "Delete", 0)}
	}
	return nil
}

// p3TypedAfter is useRemoteKeyboard.ts · typedAfter: the bar's echo of what
// was typed, the last 24 code points.
func p3TypedAfter(text, inputType string, data *string) string {
	if inputType == "deleteContentBackward" || inputType == "deleteWordBackward" {
		r := []rune(text)
		if len(r) == 0 {
			return ""
		}
		return string(r[:len(r)-1])
	}
	if inputType == "insertLineBreak" || inputType == "insertParagraph" {
		return ""
	}
	if !strings.HasPrefix(inputType, "insert") || data == nil || *data == "" {
		return text
	}
	r := []rune(text + *data)
	if len(r) > p3TypedMax {
		r = r[len(r)-p3TypedMax:]
	}
	return string(r)
}

// p3Input is one input event: its type and its data.
type p3Input struct {
	Type string
	Data *string
}

// p3InputsOf is a change to the hidden field as the browser's input events:
// what went from the end, one Backspace each, then what came, a line break
// for each newline. (The renderer reads them off beforeinput; MyGo's field
// hands over the field's new value.)
func p3InputsOf(before, after string) []p3Input {
	b, a := []rune(before), []rune(after)
	p := 0
	for p < len(b) && p < len(a) && b[p] == a[p] {
		p++
	}
	var out []p3Input
	for range b[p:] {
		out = append(out, p3Input{Type: "deleteContentBackward"})
	}
	for i, seg := range strings.Split(string(a[p:]), "\n") {
		if i > 0 {
			out = append(out, p3Input{Type: "insertLineBreak"})
		}
		if seg != "" {
			s := seg
			out = append(out, p3Input{Type: "insertText", Data: &s})
		}
	}
	return out
}

// castKeysForTest lets the cast keyboard appear even with a FINE pointer, so a
// headless simulator (a mouse, no touch) can be driven to type into the page. Set
// only by a loopback test run (COOKREW_CAST_KEYS=1, never against cookrew.dev);
// see native/console_mobile.go · castKeysTestEnabled. Off on a real phone.
var castKeysForTest bool

// SetCastKeysForTest turns the cast keyboard on for a fine pointer (a test run only).
func SetCastKeysForTest(on bool) { castKeysForTest = on }

// castTypeForTest is a value a test run types into the cast once this device holds
// control — through the very path the keyboard uses ({t:"text"}), after a mapped
// press focuses the page field. Empty on a real phone; see console_mobile.go ·
// castTypeTestValue (COOKREW_CAST_TYPE, loopback only, never against cookrew.dev).
var castTypeForTest string

// SetCastTypeForTest sets what a test run types once it holds control ("" = nothing).
func SetCastTypeForTest(s string) { castTypeForTest = s }

// p3KeysOn says whether this cast's frame takes the phone's keyboard: a touch
// screen (or a guarded test run's fine pointer), a frame up, a plain page (a
// screen card's bar carries its own).
func p3KeysOn(c *ui.Context, v *castView) bool {
	return (c.Preferences().Pointer == ui.PointerCoarse || castKeysForTest) && v.device == nil && v.open && v.frame != nil
}

// p3FrameButton is .browser-frame-btn: 30 square, 6 round, translucent ink,
// a light edge; .on in the green; disabled dimmed and dead.
func p3FrameButton(c *ui.Context, k Ink, key, label, glyph string, on, disabled bool, click func()) {
	edge, ink := ui.RGBA(255, 255, 255, 0.4), ui.RGB(255, 255, 255)
	switch {
	case disabled:
		edge, ink = ui.RGBA(255, 255, 255, 0.24), ui.RGBA(255, 255, 255, 0.5)
	case on:
		edge, ink = p6LiveDot, p6LiveDot
	}
	b := ui.Box(c.Key(key)).Size(30, 30).Radius(k.R(6)).Border(1, edge).Background(ui.RGBA(0, 0, 0, 0.55)).
		AlignItems(ui.Center).Justify(ui.Center).Label(label).Tooltip(label).Disabled(disabled).DimDisabled(false)
	if !disabled {
		b.OnClick(click)
	}
	b.Children(func() { ui.Text(c, glyph).Font(Sans).FontSize(14).TextColor(ink).NoWrap() })
}

// p3FrameKeys is the frame's ⧉ and ⌨ (MobileBrowserFrame.tsx · frameButtons,
// on a touch screen), ahead of its other buttons; steadyGap where they are not.
func (v *castView) p3FrameKeys(c *ui.Context, k Ink) {
	if !p3KeysOn(c, v) {
		steadyGap(c)
		steadyGap(c)
		return
	}
	off := !v.canDrive()
	p3FrameButton(c, k, "browser-copy", "Copy what is selected on the page", "⧉", false, off, v.p3Copy)
	label := "Show keyboard"
	if v.kbd.open {
		label = "Hide keyboard"
	}
	p3FrameButton(c, k, "browser-keyboard", label, "⌨", v.kbd.open, off, func() {
		v.kbd.open = !v.kbd.open
		v.kbd.field = p3KbdPad
	})
}

func (v *castView) p3Copy() { v.send(p3KeyMsg("c", "KeyC", p3Ctrl), false) }

// p3Forward sends one input event to the page and keeps the bar's echo.
func (v *castView) p3Forward(in p3Input, now float64) {
	for _, m := range p3KeyMsgsForInput(in.Type, in.Data) {
		v.send(m, false)
	}
	v.kbd.typed, v.kbd.typedAt = p3TypedAfter(v.kbd.typed, in.Type, in.Data), now
}

// p3KeyLayer is the keyboard's own part over the window: the hidden field
// the device's keyboard types into, and RemoteKeyBar at the window's foot.
func (s *Store) p3KeyLayer(c *ui.Context, k Ink, ww, wh float32) {
	v := s.cast
	if v == nil || !v.kbd.open || !p3KeysOn(c, v) || !v.canDrive() {
		steadyGap(c)
		return
	}
	now := nowMs()
	if v.kbd.field != p3KbdPad {
		for _, in := range p3InputsOf(p3KbdPad, v.kbd.field) {
			v.p3Forward(in, now)
		}
		v.kbd.field = p3KbdPad
	}
	if v.kbd.typed != "" {
		if left := v.kbd.typedAt + p3TypedHoldMs - now; left > 0 {
			c.After(time.Duration(left) * time.Millisecond)
		} else {
			v.kbd.typed = ""
		}
	}
	svc := c.Services()
	ui.Column(c).Absolute().Left(0).Top(wh - 47).Width(ww).ZIndex(90).Children(func() {
		ui.Box(c).Absolute().Left(0).Top(0).Size(1, 1).Opacity(0).Children(func() {
			imeTextInputBase(c.Key("remote-keyboard-"+v.id), &v.kbd.field).Label("Typing into the page").Size(1, 1).
				AutoFocus().OnSubmit(func() { v.p3Forward(p3Input{Type: "insertLineBreak"}, nowMs()) })
		})
		remoteKeyBar(c, k, ww, "", v.kbd.typed, "text", nil, keyBarActs{
			paste: func() {
				// MobileBrowserFrame.tsx · pasteIntoPage: a paste the page sees, no echo.
				if t := svc.ReadClipboard(); t != "" {
					v.send(map[string]any{"t": "paste", "text": clipUTF16(t, p3MaxTextMsg)}, false)
				}
			},
			copy: v.p3Copy,
			all:  func() { v.send(p3KeyMsg("a", "KeyA", p3Ctrl), false) },
			hide: func() { v.kbd.open = false },
		})
	})
}
