//go:build windows

package app

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/plugins/terminal"
	"github.com/egoist/mygo/ui"
)

// W3 · the terminal on Windows (native/WINDOWS-W3.md, table B): its library is
// ghostty-vt.dll, and its keys are Windows Terminal's — MyGo's DefaultKeybinds
// on Windows, which term_native.go overrides none of.

// The terminal's library: ghostty-vt.dll, found (downloaded into the cache
// under go test, checked against mygo-plugin.json's SHA-256) and loaded.
func TestW3GhosttyDLLLoads(t *testing.T) {
	path, err := terminal.LibraryPath()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "ghostty-vt.dll" {
		t.Fatalf("the terminal's library is %s", path)
	}
	if err := terminal.Load(); err != nil {
		t.Fatalf("ghostty-vt.dll did not load: %v", err)
	}
}

// Ctrl+C copies a selection and, without one, interrupts (the copy lets the
// selection go, so the next Ctrl+C interrupts); Ctrl+V and Shift+Insert paste
// the clipboard's words whole, Chinese included.
func TestW3TerminalCopyPasteOnWindows(t *testing.T) {
	w := w3OpenTerminal(t)
	interrupts := func() int { return strings.Count(w.typed(), "rr-reviewer:\x03") }
	w.tt.Key(ui.Ctrl, ui.KeyC)
	w.pump("^C without a selection", func() bool { w.tt.Frame(); return interrupts() == 1 })

	w.tt.Key(ui.Ctrl|ui.Shift, ui.KeyA)
	w.tt.Frame()
	w.tt.SetClipboard("")
	w.tt.Key(ui.Ctrl, ui.KeyC)
	w.tt.Frame()
	w.pump("the selection on the clipboard", func() bool { w.tt.Frame(); return strings.Contains(w.tt.Clipboard(), "rr-reviewer is ready") })
	if n := interrupts(); n != 1 {
		t.Fatalf("Ctrl+C with a selection interrupted the program too (%d)", n)
	}
	w.tt.Key(ui.Ctrl, ui.KeyC)
	w.pump("^C after the copy", func() bool { w.tt.Frame(); return interrupts() == 2 })

	w.tt.SetClipboard("中文 ok")
	w.tt.Key(ui.Ctrl, ui.KeyV)
	w.pump("Ctrl+V's words", func() bool { w.tt.Frame(); return strings.Contains(w.typed(), "中文 ok") })
	w.tt.SetClipboard("再来")
	w.tt.Key(ui.Shift, ui.KeyInsert)
	w.pump("Shift+Insert's words", func() bool { w.tt.Frame(); return strings.Contains(w.typed(), "再来") })
	if strings.ContainsRune(w.typed(), '�') {
		t.Fatalf("a paste was cut inside a character: %q", w.typed())
	}
}
