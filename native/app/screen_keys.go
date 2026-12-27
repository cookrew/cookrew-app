package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// The keys a phone's keyboard has not got, for a computer's screen: a row over the key bar with
// Esc, Tab, the arrows, and the four modifiers. A modifier pressed here is held for the next
// key, from this row or from the phone's own keyboard, and let go with it.

const (
	screenKeysH = 49 // the line over it, 4, a key's 44
	p3Alt       = 1
	p3Meta      = 4
	p3Shift     = 8
)

type screenKey struct {
	face, label string
	key         string // what it presses; "" for a modifier
	mod         int
}

var screenKeys = []screenKey{
	{face: "esc", label: "Escape", key: "Escape"},
	{face: "tab", label: "Tab", key: "Tab"},
	{face: "⌃", label: "Control, for the next key", mod: p3Ctrl},
	{face: "⌥", label: "Option, for the next key", mod: p3Alt},
	{face: "⇧", label: "Shift, for the next key", mod: p3Shift},
	{face: "⌘", label: "Command, for the next key", mod: p3Meta},
	{face: "←", label: "Left", key: "ArrowLeft"},
	{face: "↓", label: "Down", key: "ArrowDown"},
	{face: "↑", label: "Up", key: "ArrowUp"},
	{face: "→", label: "Right", key: "ArrowRight"},
}

// signKeys are the signs a shortcut is made with, each by the key it is on.
var signKeys = map[ui.Key][2]string{
	ui.KeyMinus: {"-", "Minus"}, ui.KeyEqual: {"=", "Equal"}, ui.KeyComma: {",", "Comma"}, ui.KeyPeriod: {".", "Period"},
	ui.KeySlash: {"/", "Slash"}, ui.KeySemicolon: {";", "Semicolon"}, ui.KeyQuote: {"'", "Quote"}, ui.KeyBackquote: {"`", "Backquote"},
	ui.KeyBracketLeft: {"[", "BracketLeft"}, ui.KeyBracketRight: {"]", "BracketRight"}, ui.KeyBackslash: {"\\", "Backslash"},
}

// signOrDigit is a digit's or a sign's key, for a shortcut on a computer's screen: a page has its
// letters alone, and leaves these to Cookrew's own shortcuts.
func signOrDigit(key ui.Key) ([2]string, bool) {
	if key >= ui.Key0 && key <= ui.Key9 {
		d := string(rune('0' + (key - ui.Key0)))
		return [2]string{d, "Digit" + d}, true
	}
	name, ok := signKeys[key]
	return name, ok
}

// screenKeyMsg is a key as the machine's own keyboard would press it. Control held here is
// Control: unmarked, a letter with it is the machine's shortcut key (vphone-input.ts), as the
// key bar's own Copy means it.
func screenKeyMsg(key, code string, mods int) map[string]any {
	m := p3KeyMsg(key, code, mods)
	if mods&p3Ctrl != 0 {
		m["control"] = true
	}
	return m
}

// heldKey is one input of the phone's keyboard as a key with the held modifiers; ok is false
// where no one key makes it (a word the keyboard put in, a paste), which goes as it is.
func heldKey(in p3Input, mods int) (map[string]any, bool) {
	switch in.Type {
	case "insertText":
		if in.Data == nil || jsLen(*in.Data) != 1 {
			return nil, false
		}
		// The phone's own capital says nothing: Shift is held here or it is not.
		char := strings.ToLower(*in.Data)
		if mods == p3Shift {
			char = strings.ToUpper(char)
		}
		code := ""
		switch b := (char)[0]; {
		case char == " ":
			char, code = "Space", "Space"
		case b >= 'a' && b <= 'z':
			code = "Key" + strings.ToUpper(char)
		case b >= '0' && b <= '9':
			code = "Digit" + char
		}
		return screenKeyMsg(char, code, mods), true
	case "insertLineBreak", "insertParagraph":
		return screenKeyMsg("Enter", "Enter", mods), true
	case "deleteContentBackward", "deleteWordBackward":
		return screenKeyMsg("Backspace", "Backspace", mods), true
	}
	return nil, false
}

// screenKeyRow draws the row, w wide.
func (v *castView) screenKeyRow(c *ui.Context, k Ink, w float32) {
	ui.Row(c).Width(w).Height(screenKeysH).Padding(4, 6, 0, 6).Gap(3).AlignItems(ui.Center).Background(ui.RGBA(20, 17, 10, .92)).
		BorderWidth(1, 0, 0, 0).BorderColor(ui.RGBA(255, 255, 255, .18)).Label("keys of the computer").Children(func() {
		for _, key := range screenKeys {
			edge, face, fill := ui.RGBA(255, 255, 255, .35), ui.RGB(255, 255, 255), ui.RGBA(255, 255, 255, .08)
			on := key.mod != 0 && v.kbd.mods&key.mod != 0
			if on {
				// As a phone's own Shift: the plate turns white, the sign dark.
				edge, face, fill = ui.Transparent, ui.RGB(20, 17, 10), ui.RGB(255, 255, 255)
			}
			b := ui.Box(c.Key(key.label)).Height(44).Grow(1).MinWidth(0).Radius(k.R(8)).Background(fill).Border(1, edge).
				AlignItems(ui.Center).Justify(ui.Center).Label(key.label)
			if on {
				b.Label(key.label + ": held")
			}
			tapFeel(b.OnClick(func() { v.pressScreenKey(key) }), k.Ink, k.R(8)).Children(func() {
				ui.Text(c, key.face).Font(spArial).FontSize(14).TextColor(face).NoWrap()
			})
		}
	})
}

func (v *castView) pressScreenKey(key screenKey) {
	if key.mod != 0 {
		v.kbd.mods ^= key.mod
		return
	}
	v.send(screenKeyMsg(key.key, key.key, v.kbd.mods), false)
	v.kbd.mods = 0
}
