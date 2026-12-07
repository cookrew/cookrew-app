//go:build windows

package deskclip

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

// TestMain runs the app's loop on the main thread, as a program does, and the
// tests beside it: MyGo's clipboard answers on that thread.
func TestMain(m *testing.M) {
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.WhenReady(func() {
		go func() { os.Exit(m.Run()) }()
	})
	if err := mygo.App.Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// powershell runs a script in Windows PowerShell, its output in UTF-8.
func powershell(t *testing.T, script string) string {
	t.Helper()
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	exe := filepath.Join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	var out, errOut bytes.Buffer
	cmd := exec.Command(exe, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
		"[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "+script)
	cmd.Stdout, cmd.Stderr = &out, &errOut
	if err := cmd.Run(); err != nil {
		t.Fatalf("powershell: %v\n%s", err, errOut.String())
	}
	return out.String()
}

// theirText is what another program reads from the clipboard (PowerShell's
// Get-Clipboard), exactly: no newline added.
func theirText(t *testing.T) string {
	t.Helper()
	return powershell(t, "[Console]::Out.Write((Get-Clipboard -Raw))")
}

// theyCopy has another program put text on the clipboard (Set-Clipboard), read
// from a UTF-8 file so that nothing between the two changes it.
func theyCopy(t *testing.T, text string) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "copy.txt")
	if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	powershell(t, fmt.Sprintf("Set-Clipboard -Value ([IO.File]::ReadAllText('%s', [Text.Encoding]::UTF8))", strings.ReplaceAll(file, "'", "''")))
}

// eventually retries what reads the clipboard another program just wrote: Windows'
// clipboard is one, and the writer may still hold it open for a moment.
func eventually(t *testing.T, what string, want string, read func() (string, error)) {
	t.Helper()
	var got string
	var err error
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if got, err = read(); err == nil && got == want {
			return
		}
	}
	t.Fatalf("%s: %q (%v), want %q", what, got, err, want)
}

// THE CHINESE CLIPBOARD ROUND TRIP ON WINDOWS (W3): what the daemon copies
// through the app (SetText) is what another program pastes, and what another
// program copies is what the daemon reads (Text): Chinese, a character outside
// the BMP, an emoji and Windows' line ends, whole.
func TestChineseClipboardRoundTrip(t *testing.T) {
	const ours = "剪贴板：你好，世界 𠀀 ok\r\n第二行 ✓"
	if err := SetText(ours); err != nil {
		t.Fatal(err)
	}
	if got, err := Text(); err != nil || got != ours {
		t.Fatalf("read back: %q %v", got, err)
	}
	if got := theirText(t); got != ours {
		t.Fatalf("another program pasted %q, want %q", got, ours)
	}

	const theirs = "另一个程序复制的：再见 👋 𠀁"
	theyCopy(t, theirs)
	eventually(t, "the app's read of another program's copy", theirs, Text)

	// Emptied: no text is "", not an error and not the last text.
	if err := mygo.Clipboard.Write(transfer.New()); err != nil {
		t.Fatal(err)
	}
	eventually(t, "an empty clipboard", "", Text)
}
