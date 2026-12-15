//go:build !js

package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// W3 · CHINESE TYPED INTO A TERMINAL ARRIVES INTACT, and the terminal keeps its
// keys (native/WINDOWS-W3.md). The agent's own terminal on the full page, the
// pane's input as the source receives it (pty:input): an input method's
// composition stays the input method's — no bytes go to the pane while it
// composes, and it is dropped when the focus leaves — and what it commits
// goes to the pane whole, in UTF-8. With Windows' keys, Ctrl+W in the terminal
// is the program's (a shell's word rubout) and Ctrl+Shift+W closes the page
// over it. The same test runs on the Windows runner, on ghostty-vt.dll.
// w3Term is the agent's own terminal on the full page, focused, with what the
// pane was sent as the source received it.
type w3Term struct {
	s    *Store
	tt   *ui.Tester
	src  *accountSource
	pump func(what string, ready func() bool)
}

func (w *w3Term) typed() string {
	w.src.mu.Lock()
	defer w.src.mu.Unlock()
	return strings.Join(w.src.typed, "|")
}

func w3OpenTerminal(t *testing.T) *w3Term {
	t.Helper()
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second*testSlow)
	t.Cleanup(cancel)
	updates := make(chan func(), 64)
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
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	pump("the crew", func() bool { return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil })
	tt := ui.NewTester(s.View, 1180, 760)
	must(tt.Click("Open Reviewer, working")) // the bench's row, into its full view (the chat page)
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	must(tt.Click("Showing chat — switch to log"))
	must(tt.Click("Showing log — switch to live"))
	tt.Frame()
	if s.term == nil || s.term.Err != nil {
		t.Fatalf("terminal: %+v", s.term)
	}
	pump("the pane's frame", func() bool { tt.Frame(); return strings.Contains(s.term.Scr.Text(), "rr-reviewer is ready") })
	must(tt.Click("Reviewer's terminal"))
	tt.Frame()
	return &w3Term{s: s, tt: tt, src: src, pump: pump}
}

func TestW3TerminalTakesChinese(t *testing.T) {
	w3On(t, "windows")
	w := w3OpenTerminal(t)
	s, tt, pump, typed := w.s, w.tt, w.pump, w.typed
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}

	// Composing: the input method's, nothing to the pane.
	tt.Compose("ni hao", 6)
	tt.Frame()
	time.Sleep(50 * time.Millisecond * testSlow)
	tt.Frame()
	if got := typed(); strings.Contains(got, "ni") {
		t.Fatalf("the composition went to the pane: %q", got)
	}
	// The candidate chosen: the characters, whole, in UTF-8.
	tt.Type("你好")
	pump("the committed characters", func() bool { tt.Frame(); return strings.Contains(typed(), "你好") })
	if got := typed(); strings.Contains(got, "ni hao") || strings.ContainsRune(got, '\uFFFD') {
		t.Fatalf("typed %q", got)
	}

	// Ctrl+W is the program's: ^W to the pane, the page stays.
	tt.Key(ui.Ctrl, ui.KeyW)
	pump("Ctrl+W", func() bool { tt.Frame(); return strings.Contains(typed(), "rr-reviewer:\x17") })
	if s.full != "rr-reviewer" {
		t.Fatalf("Ctrl+W in the terminal closed the page (full %q)", s.full)
	}

	// A composition when the focus leaves is given up, not typed.
	tt.Compose("w s", 3)
	tt.Frame()
	must(tt.Click("Prompt Reviewer"))
	tt.Frame()
	tt.Frame()
	time.Sleep(50 * time.Millisecond * testSlow)
	tt.Frame()
	if got := typed(); strings.Contains(got, "w s") {
		t.Fatalf("the composition was typed when the focus left: %q", got)
	}

	// Ctrl+Shift+W closes the page, with the terminal focused too.
	must(tt.Click("Reviewer's terminal"))
	tt.Frame()
	tt.Key(ui.Ctrl|ui.Shift, ui.KeyW)
	tt.Frame()
	if s.full != "" {
		t.Fatalf("Ctrl+Shift+W in the terminal did not close the page (full %q)", s.full)
	}
}
