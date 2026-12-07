package app

import (
	"runtime"
	"testing"
)

// macTerminalKeys stops a test where it is about to press the terminal's copy
// or paste. Those are ui.Cmd keys, Command on macOS; elsewhere ui.Cmd is Ctrl,
// which the terminal grid hands to the shell (Ctrl+C interrupts), so there is
// no key to press there. Called just before the key, so on a Linux host (the
// -race run) everything up to it still runs; macOS runs the whole test.
func macTerminalKeys(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("the terminal's copy and paste are macOS's Command keys; term_grid.go gives Ctrl to the shell")
	}
}
