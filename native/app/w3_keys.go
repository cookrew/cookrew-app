package app

import (
	"github.com/egoist/mygo/ui"
)

// W3 · THE APP'S OWN KEYS, PER PLATFORM — the table of native/WINDOWS-W3.md.
//
// One table that the app's labels, the window's shortcuts and the menus (W4,
// shell_desktop.go) read, so that a key shown is the key that works. A Mac ⌘
// key is Ctrl on Windows, unless Ctrl+<key> belongs to a terminal or a text
// field there (Ctrl+W deletes a word in a shell, Ctrl+R searches back, …):
// then the app's own key is Ctrl+Shift+<key>, as Windows Terminal's are. While
// a terminal or a field has the focus the app takes none of their keys
// (w3TextKeyWindows), nor ever one of Windows' or its input methods' keys
// (w3SystemKeyWindows).
//
// On Windows MyGo runs a menu item's own key BEFORE the focused content sees
// it, and a role item's (Edit, View, Window) only AFTER the content left it
// (internal/windows/surface.go · menuShortcut): a custom menu item may only
// carry a key heard "anywhere" here.

// keysGOOS is the platform whose keys the app uses (tests set it): runtime.GOOS
// natively, "web" or "webmac" in a browser (w3_keys_js.go), whose own keys come first.
var keysGOOS = defaultKeysGOOS()

// Shortcut is one of the app's own keys: not a field's, not a terminal's.
type Shortcut int

const (
	// ShortcutCloseTopmost closes the topmost card or page (Store.CmdW).
	ShortcutCloseTopmost Shortcut = iota
	// ShortcutQuit quits. On Windows it is the window's own Alt+F4, which
	// Windows handles: the app registers no key for it.
	ShortcutQuit
	// ShortcutPastePicture puts a copied picture into the folded prompt
	// (p1_prompt_opens.go), only while no field or terminal has the focus:
	// those paste for themselves.
	ShortcutPastePicture
	// ShortcutFullScreen is the window's full screen (MyGo's role, heard
	// after the content: a focused terminal gets F11 first).
	ShortcutFullScreen
	// ShortcutNewShell opens a new shell (shell_card.go), as terminal apps open a tab.
	ShortcutNewShell
	shortcutCount
)

// shortcutKey is a Shortcut on one platform.
type shortcutKey struct {
	// accel is the key a custom (non-role) menu item for it carries, as
	// MenuItem.Accelerator writes it: "" where a MyGo role carries the key
	// (Quit, Paste, full screen: heard after the content) or no item does.
	// label is the key as the app's own rows and hints show it.
	accel, label string
	// mods and key are what the window hears; key 0 for none.
	mods ui.Modifiers
	key  ui.Key
	// anywhere: heard while a terminal or a text field has the focus too.
	// Otherwise only while neither has it (the code checks FocusTakesText, or
	// MyGo's role order does).
	anywhere bool
}

var shortcutKeys = map[string][shortcutCount]shortcutKey{
	"darwin": {
		ShortcutCloseTopmost: {"CmdOrCtrl+W", "⌘W", ui.Super, ui.KeyW, true},
		ShortcutQuit:         {"", "⌘Q", ui.Super, ui.KeyQ, true},
		ShortcutPastePicture: {"", "⌘V", ui.Super, ui.KeyV, false},
		ShortcutFullScreen:   {"", "⌃⌘F", ui.Ctrl | ui.Super, ui.KeyF, true},
		ShortcutNewShell:     {"CmdOrCtrl+T", "⌘T", ui.Super, ui.KeyT, true},
	},
	"windows": {
		// Ctrl+W is a shell's and an agent's (delete the word before): Windows
		// Terminal's Ctrl+Shift+W, heard over a terminal too.
		ShortcutCloseTopmost: {"Ctrl+Shift+W", "Ctrl+Shift+W", ui.Ctrl | ui.Shift, ui.KeyW, true},
		ShortcutQuit:         {"", "Alt+F4", 0, 0, true},
		ShortcutPastePicture: {"", "Ctrl+V", ui.Ctrl, ui.KeyV, false},
		ShortcutFullScreen:   {"", "F11", 0, ui.KeyF11, false},
		ShortcutNewShell:     {"Ctrl+Shift+T", "Ctrl+Shift+T", ui.Ctrl | ui.Shift, ui.KeyT, true},
	},
	// THE CONSOLE IN A BROWSER: the browser hears its own keys first and never hands
	// them on — Ctrl+Shift+W (⌘⇧W on a Mac) closes the browser's window, ⌘Q quits it,
	// F11 is its full screen — so the app shows and registers none of them. Paste is
	// the page's: MyGo's web surface reads a Mac's ⌘ as Ctrl, so the key heard is
	// Ctrl+V on both and only its label differs.
	"web": {
		ShortcutPastePicture: {"", "Ctrl+V", ui.Ctrl, ui.KeyV, false},
	},
	"webmac": {
		ShortcutPastePicture: {"", "⌘V", ui.Ctrl, ui.KeyV, false},
	},
}

// shortcutOn is k on goos: a platform other than macOS and a browser has Windows'
// keys, as its terminals and fields have the same Ctrl keys.
func (k Shortcut) on(goos string) shortcutKey {
	if _, ok := shortcutKeys[goos]; !ok {
		goos = "windows"
	}
	if k < 0 || k >= shortcutCount {
		return shortcutKey{}
	}
	return shortcutKeys[goos][k]
}

// Accelerator is the key a custom menu item for k carries on goos
// (runtime.GOOS, or "windows" for a menu built in a test): "" when a MyGo role
// item carries it or no item should. On Windows a custom item's key runs
// before the focused terminal or field sees it, so only keys heard anywhere
// are given.
func (k Shortcut) Accelerator(goos string) string { return k.on(goos).accel }

// Label is k as the app's own rows and hints show it on goos: "⌘W" on a Mac,
// "Ctrl+Shift+W" on Windows.
func (k Shortcut) Label(goos string) string { return k.on(goos).label }

// keys is what the window hears for k on goos; ok is false when the app
// registers no key for it there.
func (k Shortcut) keys(goos string) (ui.Modifiers, ui.Key, bool) {
	sk := k.on(goos)
	return sk.mods, sk.key, sk.key != 0
}

// w3TextKeyWindows reports whether a key belongs to a focused terminal or
// text field on Windows, which then takes it before any app shortcut:
//   - every Ctrl+<key> without Shift or Alt (a shell's and an agent's Ctrl+W,
//     R, D, L, A, E, K, U, Z…, a field's editing keys; the terminal's Ctrl+C
//     copying a selection, else interrupting, and Ctrl+V pasting);
//   - every Alt+<key> (the terminal's Meta) and every bare function key (F10
//     quits htop and mc);
//   - the terminal's own Ctrl+Shift keys (plugins/terminal · defaultKeybinds
//     on Windows, Windows Terminal's): C, V, A, K, =, Home, End, Page Up and
//     Page Down; and Shift+Insert, Shift+Page Up and Shift+Page Down.
func w3TextKeyWindows(mods ui.Modifiers, key ui.Key) bool {
	isF := key >= ui.KeyF1 && key <= ui.KeyF12
	switch {
	case mods == 0 && isF:
		return true
	case mods&ui.Alt != 0:
		return true
	case mods == ui.Ctrl:
		return true
	case mods == ui.Ctrl|ui.Shift:
		switch key {
		case ui.KeyC, ui.KeyV, ui.KeyA, ui.KeyK, ui.KeyEqual, ui.KeyHome, ui.KeyEnd, ui.KeyPageUp, ui.KeyPageDown:
			return true
		}
	case mods == ui.Shift:
		switch key {
		case ui.KeyInsert, ui.KeyPageUp, ui.KeyPageDown:
			return true
		}
	}
	return false
}

// w3SystemKeyWindows reports whether a key is Windows' own or an input
// method's, which the app never takes: any Windows-key chord, Alt+Tab,
// Alt+Space, Alt+F4 (the window's close), Ctrl+Esc and Ctrl+Shift+Esc, and
// Microsoft Pinyin's Ctrl+Space, Ctrl+. (Chinese punctuation) and
// Ctrl+Shift+F (Simplified/Traditional).
func w3SystemKeyWindows(mods ui.Modifiers, key ui.Key) bool {
	switch {
	case mods&ui.Super != 0:
		return true
	case mods == ui.Alt && (key == ui.KeyTab || key == ui.KeySpace || key == ui.KeyF4):
		return true
	case key == ui.KeyEscape && (mods == ui.Ctrl || mods == ui.Ctrl|ui.Shift):
		return true
	case mods == ui.Ctrl && (key == ui.KeySpace || key == ui.KeyPeriod):
		return true
	case mods == ui.Ctrl|ui.Shift && key == ui.KeyF:
		return true
	}
	return false
}

// w3Keys are the app's own keys the window hears itself. On a Mac ⌘W is the
// menu's (shell_desktop.go · cookrewMenu) and nothing here. Elsewhere the
// window hears Ctrl+Shift+W over everything, a terminal included: W4's menu,
// when it carries the key, takes it first (MyGo runs a menu item's key
// before the content), so it closes once either way — and a Tester, which
// has no menu, hears it too.
func (s *Store) w3Keys(c *ui.Context) {
	if keysGOOS == "darwin" {
		return
	}
	if mods, key, ok := ShortcutCloseTopmost.keys(keysGOOS); ok && c.Shortcut(mods, key) {
		s.CmdW()
	}
	if mods, key, ok := ShortcutNewShell.keys(keysGOOS); ok && c.Shortcut(mods, key) {
		s.NewShell()
	}
}
