//go:build !js

package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// W3 · CHINESE TYPED INTO THE PROMPT ARRIVES INTACT (native/WINDOWS-W3.md, input
// methods). Microsoft Pinyin on Windows is IMM32's composition to MyGo
// (WM_IME_COMPOSITION: GCS_COMPSTR the marked text, GCS_RESULTSTR the commit),
// and the keys it takes come as VK_PROCESSKEY, which the content never sees:
// what Tester.Compose and its filter of keys stand in for here, on the runner
// as on a Mac. The agent's prompt on its full page: while the input method
// composes, nothing goes to the pane, and Enter and Esc are the input method's
// (they pick a candidate or give the composition up) — the page stays; a
// composition given up leaves the field as it was; the characters chosen, then
// Enter, reach the pane whole.
func TestW3PromptTakesChinese(t *testing.T) {
	w3On(t, "windows")
	w := w3OpenTerminal(t)
	s, tt, pump, typed := w.s, w.tt, w.pump, w.typed
	if err := tt.Click("Prompt Reviewer"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	before := typed()
	settle := func() {
		tt.Frame()
		time.Sleep(50 * time.Millisecond * testSlow)
		tt.Frame()
	}

	tt.Compose("ni hao", 6)
	settle()
	tt.Key(0, ui.KeyEnter)
	tt.Key(0, ui.KeyEscape)
	settle()
	if got := typed(); got != before {
		t.Fatalf("keys of the composition reached the pane: %q", strings.TrimPrefix(got, before))
	}
	if s.full != "rr-reviewer" {
		t.Fatalf("Esc of the composition closed the page (full %q)", s.full)
	}

	// The input method gives the composition up (its Esc): an empty composition.
	tt.Compose("", 0)
	settle()
	if got := typed(); got != before {
		t.Fatalf("the composition given up reached the pane: %q", strings.TrimPrefix(got, before))
	}

	// Typed again, the candidate chosen (the input method's commit), then Enter.
	const words = "你好，世界 𠀀"
	tt.Compose("ni hao shi jie", 14)
	tt.Frame()
	tt.Type(words)
	tt.Frame()
	tt.Key(0, ui.KeyEnter)
	pump("the words in the pane", func() bool { tt.Frame(); return strings.Contains(typed(), "rr-reviewer:\r") })
	sent := strings.TrimPrefix(typed(), before)
	// The words reach the pane intact before its Enter, however the send frames them (the
	// live line clears the agent's line first, then pastes them bracketed: prompt_send.go).
	at, enter := strings.Index(sent, words), strings.LastIndex(sent, "rr-reviewer:\r")
	if at < 0 || enter < at || !strings.HasSuffix(sent, "rr-reviewer:\r") {
		t.Fatalf("sent %q, want %q then Enter", sent, words)
	}
	if strings.Contains(sent, "ni hao") || strings.ContainsRune(sent, '\uFFFD') {
		t.Fatalf("the composition, or a broken character, was sent: %q", sent)
	}
}

// W3 · Windows' scales (native/WINDOWS-W3.md, DPI): a window moved to a
// monitor of another DPI (MyGo is per-monitor aware: WM_DPICHANGED) draws at
// the new scale the next frame. Nothing the app keeps was taken at the first
// one: the terminal's cells refit to each scale (p2_term_ground.go), its grid
// stays the pane's, and its text stays.
func TestW3TerminalAtWindowsScales(t *testing.T) {
	w := w3OpenTerminal(t)
	g, ok := w.s.term.Scr.(*ghostty)
	if !ok {
		t.Skipf("the screen is %T, not the desktop's terminal", w.s.term.Scr)
	}
	adv, line := p2Metrics(g.font)
	for _, scale := range []float32{1.25, 1.5, 1.75, 2, 1} {
		w.tt.SetScale(scale)
		for i := 0; i < 3; i++ {
			w.tt.Image()
			w.tt.Frame()
		}
		if g.scale != scale || g.cellK != p2CellWidth(adv, scale) || g.lineK != p2LineHeight(line, scale) {
			t.Errorf("at %v: the cells were laid for %v (cell %v, want %v)", scale, g.scale, g.cellK, p2CellWidth(adv, scale))
		}
		if cols, rows := w.s.term.Scr.Size(); cols != 100 || rows != 30 {
			t.Errorf("at %v: the screen is %d×%d, not the pane's 100×30", scale, cols, rows)
		}
		if !strings.Contains(w.s.term.Scr.Text(), "rr-reviewer is ready") {
			t.Errorf("at %v: the pane's text is gone: %q", scale, w.s.term.Scr.Text())
		}
		if b := w.tt.Image().Bounds(); b.Dx() != int(1180*scale+0.5) {
			t.Errorf("at %v: the window drew %d px wide", scale, b.Dx())
		}
	}
}
