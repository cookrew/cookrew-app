package app

import "github.com/egoist/mygo/ui"

// The Edit menu on a browser card's page, and the page's copy back on this
// Mac's clipboard.
//
// The desktop's menu bar has Edit (shell_desktop.go · RoleEditMenu), so AppKit
// takes ⌘C, ⌘X, ⌘A, ⌘Z, ⇧⌘Z and ⌘V as the menu's key equivalents: they come to
// the focused page as InputCommand, never as keys, and were dropped. Each goes
// to the page as the key a Mac's Chrome binds the command to (cast-input.ts ·
// EDIT_COMMANDS: Meta+KeyC is copy, …); a paste goes as the clipboard's words
// (cast-viewer.ts · paste), as the phone's bar sends them (p3_keyboard.go).
//
// What the page then copies comes back as t:"copy" (cast-viewer.ts ·
// copyListener, only after this viewer's own input) and goes on the clipboard,
// as the renderer put it there (useBrowserStream.ts · msg.kind === 'copy').

const castModMeta, castModShift = 4, 8

// castEditKeys is each Edit menu command as the key that does it on the page.
var castEditKeys = map[string]struct {
	key, code string
	mods      int
}{
	"copy":      {"c", "KeyC", castModMeta},
	"cut":       {"x", "KeyX", castModMeta},
	"selectAll": {"a", "KeyA", castModMeta},
	"undo":      {"z", "KeyZ", castModMeta},
	"redo":      {"z", "KeyZ", castModMeta | castModShift},
}

// editCommand sends an Edit menu command to the page; false for one the page has no use for.
func (v *castView) editCommand(c *ui.Context, name string) bool {
	if k, ok := castEditKeys[name]; ok {
		v.send(map[string]any{"t": "key", "key": k.key, "code": k.code, "mods": k.mods}, false)
		return true
	}
	if name != "paste" && name != "pasteAndMatchStyle" {
		return false
	}
	if t := c.Services().ReadClipboard(); t != "" {
		v.send(map[string]any{"t": "paste", "text": clipUTF16(t, p3MaxTextMsg)}, false)
	}
	return true
}

// tookCopy keeps what the page copied for the clipboard (take, on the line's update).
func (v *castView) tookCopy(m map[string]any) {
	if t, ok := m["text"].(string); ok && t != "" {
		v.copied = t
	}
}

// flushCopy writes what the page copied to the clipboard, once, from the build that shows the page.
func (v *castView) flushCopy(c *ui.Context) {
	if v.copied == "" {
		return
	}
	t := v.copied
	v.copied = ""
	c.WriteClipboardThen(t, func(error) {})
}
