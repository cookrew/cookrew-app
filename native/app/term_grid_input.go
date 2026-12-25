package app

import (
	"strings"

	uv "github.com/charmbracelet/ultraviolet"
	"github.com/egoist/mygo/ui"
)

// WHAT THE GRID TAKES: keys, a keyboard's and an input method's words, the wheel and a finger's
// drag, a pinch, and the pointer's selection (term_grid_select.go).

const (
	gridFontMin = 8
	gridFontMax = 26
)

// gridMods are the modifiers as the person pressed them. A Mac's browser build hears Command as
// Control and Control as Command (MyGo's web surface, for the app's shortcuts): left so, Control-C
// never reached the shell, and Command-C, meant to copy, stopped what ran in it.
func gridMods(m ui.Modifiers) ui.Modifiers {
	if keysGOOS != "webmac" {
		return m
	}
	out := m &^ (ui.Ctrl | ui.Super)
	if m&ui.Ctrl != 0 {
		out |= ui.Super
	}
	if m&ui.Super != 0 {
		out |= ui.Ctrl
	}
	return out
}

// gridKeysMac is whether the app's own keys are Command's here.
func gridKeysMac() bool { return keysGOOS == "webmac" || keysGOOS == "darwin" }

func (g *grid) input(ev ui.InputEvent, svc ui.Services) bool {
	switch ev.Kind {
	case ui.InputText:
		g.composed(ev.Text)
		return true
	case ui.InputCompose:
		g.mu.Lock()
		if ev.Text != "" && !strings.HasPrefix(ev.Text, g.given) {
			g.given = "" // another composition; an empty one ends it, and its words come next
		}
		g.preedit = strings.TrimPrefix(ev.Text, g.given)
		g.mu.Unlock()
		return true
	case ui.InputCommand:
		return g.command(ev.Text, svc)
	case ui.InputScroll:
		return g.scrollBy(ev.DY)
	case ui.InputZoom:
		if ev.Scale > 0 {
			g.mu.Lock()
			g.font = min(max(g.font*ev.Scale, gridFontMin), gridFontMax)
			g.mu.Unlock()
		}
		return true
	case ui.InputPointerDown, ui.InputPointerMove, ui.InputPointerUp:
		return g.pointer(ev, svc)
	case ui.InputKeyDown:
		return g.key(gridMods(ev.Mods), ev.Key, svc)
	}
	return false
}

// pointer selects with a mouse; a finger's press is left to the toolkit (a tap takes the keyboard, a
// drag scrolls, a hold opens the menu), but where it was is kept for that menu.
func (g *grid) pointer(ev ui.InputEvent, svc ui.Services) bool {
	switch {
	case ev.Kind == ui.InputPointerDown:
		(*liveTerm)(g.conn).pressed()
		if ev.Pointer == ui.PointerTouch {
			g.mu.Lock()
			g.held, g.touchX, g.touchY = true, ev.X, ev.Y
			g.mu.Unlock()
			return false
		}
		if ev.Button != 0 {
			return false
		}
		g.selectAt(ev.X, ev.Y, ev.Clicks)
		g.selecting = true
		return true
	case ev.Kind == ui.InputPointerMove && g.selecting && ev.Button == 0:
		if ev.Pointer != ui.PointerTouch {
			g.selectTo(ev.X, ev.Y)
		}
		return true
	case ev.Kind == ui.InputPointerUp && g.selecting:
		g.selecting = false
		if !ev.Canceled {
			g.copyWords(svc, g.Selected()) // as the drag ends, as the desktop's terminal does
		}
		return true
	}
	return false
}

// command is one of the Edit menu's, or a browser's paste.
func (g *grid) command(name string, svc ui.Services) bool {
	switch name {
	case "paste":
		return g.paste(svc)
	case "copy":
		words := g.Selected()
		g.copyWords(svc, words)
		return words != ""
	case "selectAll":
		g.selectAll()
		return true
	}
	return false
}

func (g *grid) selectAll() {
	g.cells.RLock()
	defer g.cells.RUnlock()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sel = gridSel{on: true, hx: g.emu.Emulator.Width() - 1, hy: g.hist() + g.emu.Emulator.Height() - 1}
}

// key is a key pressed, with the modifiers as pressed.
func (g *grid) key(mods ui.Modifiers, key ui.Key, svc ui.Services) bool {
	copyKeys := key == ui.KeyC && (mods == ui.Super || mods == ui.Ctrl|ui.Shift || mods == ui.Ctrl && !gridKeysMac())
	if copyKeys {
		if words := g.Selected(); words != "" {
			g.copyWords(svc, words)
			g.unselect()
			return true
		}
		if mods != ui.Ctrl {
			return true // nothing to copy: never an interrupt
		}
	}
	if mods == ui.Super {
		switch key {
		case ui.KeyK:
			g.type_("\x0c") // the shell's own clear (term_native.go · OnClear)
			return true
		case ui.KeyA:
			g.selectAll()
			return true
		}
	}
	if mods&ui.Super != 0 {
		return false // the app's and the browser's shortcuts
	}
	return g.PressKey(mods, key)
}

// PressKey sends a key as the pane's program asked for it (its cursor keys' mode).
func (g *grid) PressKey(mods ui.Modifiers, key ui.Key) bool {
	k, ok := uvKey(key)
	if !ok {
		return false
	}
	var mod uv.KeyMod
	if mods&ui.Ctrl != 0 {
		mod |= uv.ModCtrl
	}
	if mods&ui.Alt != 0 {
		mod |= uv.ModAlt
	}
	if mods&ui.Shift != 0 {
		mod |= uv.ModShift
	}
	// A letter without Ctrl or Alt comes as text.
	if k >= 'a' && k <= 'z' && mod&(uv.ModCtrl|uv.ModAlt) == 0 {
		return false
	}
	if mod == uv.ModShift && (key == ui.KeyEnter || key == ui.KeyBackspace) {
		mod = 0 // a phone's keyboard holds Shift at a line's start
	}
	g.flush()
	g.typing()
	g.emu.SendKey(uv.KeyPressEvent{Code: k, Mod: mod})
	return true
}

// composed is text typed, or an input method's once it is settled on; the part of it that went
// ahead (flush) is not sent twice.
func (g *grid) composed(text string) {
	g.mu.Lock()
	text = strings.TrimPrefix(text, g.given)
	g.given, g.preedit = "", ""
	ctrl := g.ctrl
	g.ctrl = false
	g.mu.Unlock()
	if ctrl && len(text) == 1 {
		if c := strings.ToLower(text)[0]; c >= 'a' && c <= 'z' || c == '[' || c == '\\' || c == ']' {
			g.type_(string(rune(c & 0x1f)))
			return
		}
	}
	g.type_(text)
}

// flush sends the words an input method still holds, before a key that acts on them (Enter, Tab).
func (g *grid) flush() {
	g.mu.Lock()
	words := g.preedit
	g.given += words
	g.preedit = ""
	g.mu.Unlock()
	if words != "" {
		g.typing()
		g.emu.SendText(words)
	}
}

// type_ sends text to the pane.
func (g *grid) type_(text string) {
	if text == "" {
		return
	}
	g.typing()
	g.emu.SendText(text)
}

// typing brings the view to its foot and drops the selection, as typing in any terminal does.
func (g *grid) typing() {
	g.mu.Lock()
	g.scroll, g.rest, g.sel = 0, 0, gridSel{}
	g.mu.Unlock()
}

// scrollBy moves the view by dy, down the content when positive. A finger and a touchpad move by
// less than a row at a time: what is left of a row is kept for the next move (cut off at each, a
// slow drag never moved at all). At the history's end it takes nothing, so a flick stops there.
func (g *grid) scrollBy(dy float32) bool {
	g.mu.Lock()
	if g.rh <= 0 {
		g.mu.Unlock()
		return false
	}
	if dy > 0 != (g.rest > 0) {
		g.rest = 0
	}
	g.rest += dy / g.rh
	rows := int(g.rest)
	g.rest -= float32(rows)
	g.mu.Unlock()
	if rows == 0 {
		return true
	}
	// The pane's own scrolling, as it asked for the wheel (live_mouse.go), else its history here.
	if w := g.mouse.wheel(rows); w != "" {
		g.conn.input(w) // no use of the pane's size (Write): a finger reading an agent's screen must not narrow the desk's
		return true
	}
	if (*liveTerm)(g.conn).p4Wheel(rows) {
		return true
	}
	g.cells.RLock()
	hist := g.hist()
	g.cells.RUnlock()
	g.mu.Lock()
	defer g.mu.Unlock()
	was := g.scroll
	g.scroll = min(max(g.scroll-rows, 0), hist)
	return g.scroll != was
}

// ArmCtrl holds Control for the next letter typed, a phone's keyboard having none; CtrlArmed says so.
func (g *grid) ArmCtrl(on bool) {
	g.mu.Lock()
	g.ctrl = on
	g.mu.Unlock()
}

func (g *grid) CtrlArmed() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.ctrl
}

// HistoryRows is how many rows the view can scroll up to (p4_live_scroll.go).
func (g *grid) HistoryRows() int { return int(g.histRows.Load()) }

// Filter keeps the stream's mouse modes from the emulator, as on the desktop (live_mouse.go).
func (g *grid) Filter(chunk string) string { return g.mouse.Filter(chunk) }
