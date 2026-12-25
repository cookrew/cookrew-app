package app

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// w3On makes the app use goos's keys for the rest of the test.
func w3On(t *testing.T, goos string) {
	t.Helper()
	old := keysGOOS
	keysGOOS = goos
	t.Cleanup(func() { keysGOOS = old })
}

// The table (native/WINDOWS-W3.md): what each platform shows and hears; on
// Windows no app key heard over a terminal or a field is one of theirs, and
// none is Windows' own or an input method's.
func TestW3KeyTable(t *testing.T) {
	if ui.KeyF12-ui.KeyF1 != 11 {
		t.Fatalf("F1…F12 are not one range: %d", ui.KeyF12-ui.KeyF1) // w3TextKeyWindows reads them as one
	}
	labels := map[string][shortcutCount]string{
		"darwin":  {"⌘W", "⌘Q", "⌘V", "⌃⌘F", "⌘T"},
		"windows": {"Ctrl+Shift+W", "Alt+F4", "Ctrl+V", "F11", "Ctrl+Shift+T"},
		"linux":   {"Ctrl+Shift+W", "Alt+F4", "Ctrl+V", "F11", "Ctrl+Shift+T"},
		// A browser keeps Ctrl+Shift+W / ⌘⇧W (closes its window), ⌘Q and F11 for itself.
		"web":    {"", "", "Ctrl+V", "", ""},
		"webmac": {"", "", "⌘V", "", ""},
	}
	for goos, want := range labels {
		for k := Shortcut(0); k < shortcutCount; k++ {
			if got := k.Label(goos); got != want[k] {
				t.Errorf("%s: shortcut %d is labelled %q, want %q", goos, k, got, want[k])
			}
		}
	}
	// The Mac menu keeps the key it had (cmd_w_menu_test.go); W4's Windows menu takes the table's.
	for goos, want := range map[string]string{"darwin": "CmdOrCtrl+W", "windows": "Ctrl+Shift+W"} {
		if got := ShortcutCloseTopmost.Accelerator(goos); got != want {
			t.Errorf("%s: Close's accelerator %q, want %q", goos, got, want)
		}
	}
	// Only Close and New Shell are custom menu items; the others are MyGo's roles or no item.
	for _, goos := range []string{"darwin", "windows"} {
		for k := ShortcutCloseTopmost + 1; k < ShortcutNewShell; k++ {
			if got := k.Accelerator(goos); got != "" {
				t.Errorf("%s: shortcut %d gives a custom menu item %q", goos, k, got)
			}
		}
	}
	for k := Shortcut(0); k < shortcutCount; k++ {
		sk := k.on("windows")
		if sk.key == 0 {
			continue
		}
		if w3SystemKeyWindows(sk.mods, sk.key) {
			t.Errorf("shortcut %d takes Windows' own key %s", k, sk.label)
		}
		if sk.anywhere && w3TextKeyWindows(sk.mods, sk.key) {
			t.Errorf("shortcut %d is heard over a terminal, but %s is a terminal's or a field's", k, sk.label)
		}
		// A custom menu item's key runs before the focused content on Windows: only a
		// key heard anywhere may be one.
		if sk.accel != "" && !sk.anywhere {
			t.Errorf("shortcut %d gives a menu item %s, which would take it from a terminal", k, sk.accel)
		}
	}
	// The keys of a terminal and of a field the owner named are theirs.
	for _, k := range []struct {
		mods ui.Modifiers
		key  ui.Key
		name string
	}{
		{ui.Ctrl, ui.KeyW, "Ctrl+W"}, {ui.Ctrl, ui.KeyR, "Ctrl+R"}, {ui.Ctrl, ui.KeyC, "Ctrl+C"}, {ui.Ctrl, ui.KeyV, "Ctrl+V"},
		{ui.Ctrl, ui.KeyD, "Ctrl+D"}, {ui.Ctrl, ui.KeyL, "Ctrl+L"}, {ui.Alt, ui.KeyB, "Alt+B"}, {0, ui.KeyF10, "F10"},
		{ui.Ctrl | ui.Shift, ui.KeyC, "Ctrl+Shift+C"}, {ui.Ctrl | ui.Shift, ui.KeyV, "Ctrl+Shift+V"}, {ui.Shift, ui.KeyInsert, "Shift+Insert"},
	} {
		if !w3TextKeyWindows(k.mods, k.key) {
			t.Errorf("%s is not a terminal's or a field's", k.name)
		}
	}
	if w3TextKeyWindows(ui.Ctrl|ui.Shift, ui.KeyW) {
		t.Error("Ctrl+Shift+W counted as a terminal's")
	}
}

// Close: on Windows Ctrl+Shift+W closes the page over the window and Ctrl+W, a
// shell's word rubout, closes nothing; on a Mac neither does (⌘W is the menu's).
// The ⋯ row shows the platform's key.
func TestW3CloseTopmostKeys(t *testing.T) {
	for _, goos := range []string{"windows", "darwin"} {
		t.Run(goos, func(t *testing.T) {
			w3On(t, goos)
			s, settle := p5Store(t)
			s.openFull("rr-reviewer")
			settle()
			tt := ui.NewTester(s.View, 1180, 760)
			tt.Frame()
			settle()
			tt.Frame()
			if s.full != "rr-reviewer" {
				t.Fatalf("no page: full %q", s.full)
			}
			s.moreOpen = true
			tt.Frame()
			// The row's key is in capitals, as the renderer's <kbd> ("ESC").
			label, other := "CTRL+SHIFT+W", "⌘W"
			if goos == "darwin" {
				label, other = other, label
			}
			if !tt.HasText(label) || tt.HasText(other) || tt.HasText(Caps(other)) {
				t.Errorf("the ⋯ row: want %q, not %q, in %q", label, other, tt.Texts())
			}
			s.moreOpen = false
			tt.Frame()
			tt.Key(ui.Ctrl, ui.KeyW)
			tt.Frame()
			if s.full != "rr-reviewer" {
				t.Fatal("Ctrl+W closed the page")
			}
			tt.Key(ui.Ctrl|ui.Shift, ui.KeyW)
			tt.Frame()
			if closed := s.full == ""; closed != (goos != "darwin") {
				t.Fatalf("Ctrl+Shift+W closed the page: %v", closed)
			}
		})
	}
}

// On Windows the folded prompt takes a picture pasted with Ctrl+V; Win+V is
// Windows' clipboard history and never the app's.
func TestW3PastePictureOnWindows(t *testing.T) {
	w3On(t, "windows")
	src := &promptSource{accountSource: &accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	pump := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s", what)
			}
		}
	}
	pump("the crew", func() bool {
		return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.Activity) > 0
	})
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	tt.Frame()
	tt.SetClipboardData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, []byte("\x89PNG\r\n\x1a\nx")))))
	tt.Key(ui.Super, ui.KeyV) // ⌘ itself: on Windows the Win key, and Win+V is the system's clipboard history
	tt.Frame()
	if s.pr.open {
		t.Fatal("Win+V opened the box")
	}
	tt.Key(ui.Ctrl, ui.KeyV)
	tt.Frame()
	if !s.pr.open {
		t.Fatal("Ctrl+V with a picture did not open the folded box")
	}
	to, _ := s.promptTo()
	draft := s.promptDraft(to)
	pump("the picture in the draft", func() bool { tt.Frame(); return strings.Contains(*draft, "/tmp/att/") })
}

// THE TESTS PRESS THE PLATFORM'S KEYS (W3). A test that means "the platform's
// ⌘" — select all, paste, the end of a text — presses ui.Cmd: ⌘ on a Mac,
// Ctrl on Windows, as MyGo's text and terminal take it. ui.Super is the Win
// key on Windows, so a test pressing it fails on the Windows runner only
// (cards_flow, browser_layer, launch_settings, p1_prompt_opens,
// p1_card_attach, p8_attach_drop did, in run 47033313277). Where a test means
// the key itself, its line says so: "⌘ itself".
func TestW3TestsPressThePlatformsKeys(t *testing.T) {
	press := regexp.MustCompile(`\.Key\w*\([^)]*\bui\.Super\b`) // tt.Key(ui.Super, …), view.KeyDown(ui.Shift|ui.Super, …)
	var bad []string
	err := filepath.WalkDir("..", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (d.Name() == "node_modules" || d.Name() == "build" || strings.HasPrefix(d.Name(), ".")) && path != ".." {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(path, "_test.go") {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if strings.Contains(string(b), "//go:build darwin") {
			return nil // a Mac's own test
		}
		for i, line := range strings.Split(string(b), "\n") {
			if press.MatchString(line) && !strings.Contains(line, "⌘ itself") {
				bad = append(bad, fmt.Sprintf("%s:%d: %s", path, i+1, strings.TrimSpace(line)))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(bad) > 0 {
		t.Errorf("ui.Super pressed for the platform's ⌘ (press ui.Cmd, or say \"⌘ itself\" on the line):\n%s", strings.Join(bad, "\n"))
	}
}

// In a browser the Retire row shows no key and the window registers none: the
// browser closes its own window on Ctrl+Shift+W (⌘⇧W) before the page hears it.
func TestW3WebKeysLeaveTheBrowsersOwn(t *testing.T) {
	for _, goos := range []string{"web", "webmac"} {
		if _, _, ok := ShortcutCloseTopmost.keys(goos); ok {
			t.Errorf("%s: Close registers a key the browser keeps", goos)
		}
		mods, key, ok := ShortcutPastePicture.keys(goos)
		if !ok || mods != ui.Ctrl || key != ui.KeyV {
			t.Errorf("%s: paste hears %v+%v (ok %v), want Ctrl+V (MyGo reads a Mac's ⌘ as Ctrl)", goos, mods, key, ok)
		}
	}
}
