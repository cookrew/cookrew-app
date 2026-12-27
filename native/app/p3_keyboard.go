package app

import (
	"strings"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

// THE PHONE'S KEYBOARD ON A REMOTE PAGE (useRemoteKeyboard.ts, touch mode,
// with RemoteKeyBar.tsx over it): on a coarse pointer the frame carries ⧉
// (copy what the page has selected) and ⌨, which raises the device's
// keyboard into a hidden field. What lands in the field is turned into the
// browser's input types and forwarded as the cast's key / text / paste
// messages, and RemoteKeyBar stands over the keyboard with what was typed.
//
// The field watch (a tap on the page's field, or a focus right after a tap,
// raises the keyboard by itself) is p3_fields.go.
//
// The focused field's mode (the field watch's) dresses the hidden field and
// the bar: a password field types secure and echoes dots (p3FieldInput).
//
// Not carried over (yet): IME compositions sent as they are composed,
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

// p3Keyboard is one cast's keyboard: open, the hidden field, the typed echo,
// and the field watch's own (p3_fields.go).
type p3Keyboard struct {
	open    bool
	field   string
	typed   string
	typedAt float64

	on       bool    // the phone's keys are on this cast now (p3KeysOn, as last built)
	watching bool    // t:"watch-fields" was sent on this line
	auto     bool    // opened for a field of the page, not by ⌨
	raisedAt float64 // when auto opened it
	closeAt  float64 // an auto keyboard whose field let go closes then; 0: none
	tapAt    float64 // the last tap on the page
	mods     int     // a computer's modifiers held for the next key (screen_keys.go)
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

// p3KeysOn says whether this cast's frame takes the phone's keyboard: a touch
// screen, a frame up, and a page, a computer's screen or a device that takes
// input (MobileBrowserFrame.tsx · interactive || banded). A screen card's bar
// never carried keys of its own (use_overlay.go · remoteBarView), so leaving
// screens out left the phone app nothing to type into a Mac with (T4).
func p3KeysOn(c *ui.Context, v *castView) bool {
	return fingerFirst(c) && p3KeysFor(v)
}

// p3KeysFor is p3KeysOn past the pointer.
func p3KeysFor(v *castView) bool {
	if !v.open || v.frame == nil {
		return false
	}
	return v.device == nil || v.device.Use == "computer" || v.device.Input
}

// p3CanType is whether keys reach the page now: a screen says so in its status (input).
func p3CanType(v *castView) bool {
	return v.canDrive() && (v.device == nil || v.device.Input)
}

// p3KeepsKeys is whether an open keyboard stays up while the page cannot take
// a key this moment: its viewport is changing, or its picture is a revision
// behind. The keyboard changes the view's height, the view offers the page that
// height, and the page is between two sizes for a moment; taking the hidden
// field away then dropped the keyboard, which changed the height again, and so
// on without end (owner 2026-12-22: "键盘不停唤起落下"). Only a page an agent
// holds, or a screen that takes no input, lets the keyboard go.
func p3KeepsKeys(v *castView) bool {
	return v.open && !v.agentHeld && (v.device == nil || v.device.Input)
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
	// 30 square, 6 apart and 8 from the page's edges: under a finger each takes its press into
	// that space (hit_slop.go).
	sl := hitSlop(c, 30, 30, 3, 7)
	b := slopBox(c.Key(key), 30, 30, sl).Label(label).Tooltip(label).Disabled(disabled).DimDisabled(false)
	if !disabled {
		tapFeelIn(b.OnClick(click), k.Ink, k.R(6), sl)
	}
	b.Children(func() {
		slopFace(ui.Box(c).Size(30, 30).Radius(k.R(6)).Border(1, edge).Background(ui.RGBA(0, 0, 0, 0.55)).AlignItems(ui.Center).Justify(ui.Center)).Children(func() {
			ui.Text(c, glyph).Font(Sans).FontSize(14).TextColor(ink).NoWrap()
		})
	})
}

// p3FrameKeys is the frame's ⧉ and ⌨ (MobileBrowserFrame.tsx · frameButtons,
// on a touch screen), ahead of its other buttons; steadyGap where they are not.
func (v *castView) p3FrameKeys(c *ui.Context, k Ink) {
	v.kbd.on = p3KeysOn(c, v)
	if !v.kbd.on {
		steadyGap(c)
		steadyGap(c)
		return
	}
	v.watchFields()
	off := !p3CanType(v)
	p3FrameButton(c, k, "browser-copy", "Copy what is selected on the page", "⧉", false, off, v.p3Copy)
	label := "Show keyboard"
	if v.kbd.open {
		label = "Hide keyboard"
	}
	p3FrameButton(c, k, "browser-keyboard", label, "⌨", v.kbd.open, off, func() {
		v.kbd.open = !v.kbd.open
		v.kbd.field = p3KbdPad
		v.kbd.auto, v.kbd.closeAt = false, 0 // the person's now: only they close it
	})
}

func (v *castView) p3Copy() { v.send(p3KeyMsg("c", "KeyC", p3Ctrl), false) }

// p3Forward sends one input event to the page and keeps the bar's echo.
func (v *castView) p3Forward(in p3Input, now float64) {
	if held := v.kbd.mods; held != 0 {
		v.kbd.mods = 0
		if m, ok := heldKey(in, held); ok {
			v.send(m, false)
			return
		}
	}
	for _, m := range p3KeyMsgsForInput(in.Type, in.Data) {
		v.send(m, false)
	}
	data := in.Data
	if v.p3FocusMode() == "password" && data != nil {
		// A password is sent, never kept: the echo holds one dot a character.
		dots := strings.Repeat("•", utf8.RuneCountInString(*data))
		data = &dots
	}
	v.kbd.typed, v.kbd.typedAt = p3TypedAfter(v.kbd.typed, in.Type, data), now
}

// p3FocusMode is the keyboard of the page's focused field, as the field watch
// last told (p3_fields.go); "text" when no field is known to have the focus.
func (v *castView) p3FocusMode() string {
	if v.fields != nil && v.fields.focusEditable {
		return v.fields.focusMode
	}
	return "text"
}

// p3FieldInput dresses the hidden field the device's keyboard types into as
// the page's focused field: a password one is secure (no echo, no learning,
// no autocorrect, the phone's passwords offered), the others get their layout.
func p3FieldInput(el ui.Element, mode string) ui.Element {
	switch mode {
	case "password":
		return el.Password().Autocorrect(false).Autofill(ui.AutofillPassword)
	case "email":
		return el.Keyboard(ui.KeyboardEmail).Autocorrect(false)
	case "url":
		return el.Keyboard(ui.KeyboardURL).Autocorrect(false)
	case "numeric":
		return el.Keyboard(ui.KeyboardNumber).Autocorrect(false)
	case "decimal":
		return el.Keyboard(ui.KeyboardDecimal).Autocorrect(false)
	case "tel":
		return el.Keyboard(ui.KeyboardPhone).Autocorrect(false)
	case "search":
		return el.Keyboard(ui.KeyboardSearch)
	}
	return el
}

// keysOver is how much of the window's foot the key bar stands over now. The frame's own buttons
// stand over it, or they showed through it and Fit could not be pressed.
func (v *castView) keysOver(c *ui.Context) float32 {
	switch {
	case !v.kbd.open || !p3KeysOn(c, v) || !p3KeepsKeys(v):
		return 0
	case v.isComputer():
		return 47 + screenKeysH
	}
	return 47
}

// p3KeyLayer is the keyboard's own part over the window: the hidden field
// the device's keyboard types into, and RemoteKeyBar at the window's foot.
func (s *Store) p3KeyLayer(c *ui.Context, k Ink, ww, wh float32) {
	v := s.cast
	if v != nil && s.artDesk.open[v.id] && deskPhone(c) {
		steadyGap(c)
		return // the feedback sheet owns the phone's keyboard while it is open
	}
	now := nowMs()
	if v != nil {
		if left := v.settleKeys(now); left > 0 {
			c.After(time.Duration(left) * time.Millisecond)
		}
	}
	if v == nil || !v.kbd.open || !p3KeysOn(c, v) || !p3KeepsKeys(v) {
		steadyGap(c)
		return
	}
	// What is typed while the page is between two sizes waits in the field and goes once it can.
	taken := p3CanType(v) && v.kbd.field != p3KbdPad
	if taken {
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
	mode := v.p3FocusMode()
	z := 90
	if s.browser.full {
		z = 401 // over the page in full screen (art_full.go), which is where the typing goes
	}
	top := wh - v.keysOver(c)
	// A press on its keys leaves the hidden field the focus, or the phone's keyboard goes down under it.
	ui.Column(c).Absolute().Left(0).Top(top).Width(ww).ZIndex(z).KeepFocus().Children(func() {
		ui.Box(c).Absolute().Left(0).Top(0).Size(1, 1).Opacity(0).Children(func() {
			in := p3FieldInput(imeTextInputBase(c.Key("remote-keyboard-"+v.id), &v.kbd.field), mode)
			if taken {
				// The seed is whole again, and the caret goes back behind it: left where a Backspace
				// put it, it reached the front after 24 of them and there was nothing more to delete.
				in.SetTextSelection(len(p3KbdPad), len(p3KbdPad))
			}
			in.Label("Typing into the page").Size(1, 1).
				AutoFocus().OnSubmit(func() { v.p3Forward(p3Input{Type: "insertLineBreak"}, nowMs()) })
		})
		if v.isComputer() {
			v.screenKeyRow(c, k, ww)
		} else {
			steadyGap(c)
		}
		remoteKeyBar(c, k, ww, "", v.kbd.typed, mode, nil, keyBarActs{
			paste: func() {
				// MobileBrowserFrame.tsx · pasteIntoPage: a paste the page sees, no echo.
				if t := svc.ReadClipboard(); t != "" {
					v.send(map[string]any{"t": "paste", "text": clipUTF16(t, p3MaxTextMsg)}, false)
				}
			},
			copy: v.p3Copy,
			all:  func() { v.send(p3KeyMsg("a", "KeyA", p3Ctrl), false) },
			hide: func() { v.kbd.open, v.kbd.auto, v.kbd.closeAt, v.kbd.mods = false, false, 0, 0 },
		})
	})
}
