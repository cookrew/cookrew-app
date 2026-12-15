package app

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// DRAG-SELECT ON A BROWSER CARD'S PAGE (owner 2026-12-05: on the desktop, text
// in a browser card's page cannot be selected). Chrome extends a selection only
// while each mouseMoved names the held button (cast-input.ts · heldButtons), so
// a drag must reach the line as down, moves with buttons:1, then up — each
// bound to the revision on screen and the newest frame painted — while Chrome
// repaints the selection under it. Driven in every place the page is shown.

type castDragRig struct {
	t       *testing.T
	s       *Store
	src     *p2MacCasts
	tt      *ui.Tester
	updates chan func()
	ctx     context.Context
}

func newCastDragRig(t *testing.T) *castDragRig {
	t.Helper()
	fx := loadFixture(t)
	var canvas map[string]any
	if err := json.Unmarshal(fx.Canvas, &canvas); err != nil {
		t.Fatal(err)
	}
	for _, n := range canvas["nodes"].([]any) {
		if node := n.(map[string]any); node["id"] == "rr-browser" {
			node["tabs"] = []any{map[string]any{"id": "tab-a", "url": "https://example.com/", "title": "Example Domain"}}
			node["activeTabId"] = "tab-a"
			node["url"] = "https://example.com/"
		}
	}
	fx.Canvas, _ = json.Marshal(canvas)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second*testSlow)
	t.Cleanup(cancel)
	r := &castDragRig{t: t, src: &p2MacCasts{accountSource: &accountSource{fx: fx}, front: "tab-a"}, updates: make(chan func(), 256), ctx: ctx}
	r.s = &Store{stop: StopArtifacts}
	r.s.Run(ctx, r.src, func(fn func()) { r.updates <- fn })
	r.tt = ui.NewTester(r.s.View, 1180, 760)
	return r
}

func (r *castDragRig) poll(what string, ready func() bool) {
	r.t.Helper()
	for {
		r.tt.Frame()
		if ready() {
			return
		}
		select {
		case fn := <-r.updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		case <-r.ctx.Done():
			r.t.Fatalf("%s: %q", what, r.tt.Texts())
		}
	}
}

// settle runs what the line has said and builds a frame.
func (r *castDragRig) settle() {
	for {
		select {
		case fn := <-r.updates:
			fn()
		default:
			r.tt.Frame()
			return
		}
	}
}

func (r *castDragRig) live() {
	r.t.Helper()
	r.poll("the page live at the view's size", func() bool {
		v := r.s.cast
		return v != nil && v.canDrive() && v.w == v.asked.cols && v.h == v.asked.rows
	})
}

// repaint is Chrome painting the selection anew: a frame of the line in use.
func (r *castDragRig) repaint() {
	r.src.mu.Lock()
	l := r.src.lines[len(r.src.lines)-1]
	r.src.mu.Unlock()
	l.paint()
}

func (r *castDragRig) clearSent() {
	r.src.mu.Lock()
	r.src.sent = nil
	r.src.mu.Unlock()
}

// pointerSent is what went up the line for the pointer, in order.
func (r *castDragRig) pointerSent() []map[string]any {
	r.src.mu.Lock()
	defer r.src.mu.Unlock()
	var out []map[string]any
	for _, m := range r.src.sent {
		switch m["t"] {
		case "down", "move", "up", "touchstart", "touchmove", "touchend", "tap":
			out = append(out, m)
		}
	}
	return out
}

// drag presses the page at its left, moves across it a frame at a time while
// the page repaints, and lets go: what the line got for it.
func (r *castDragRig) drag(label string) []map[string]any {
	r.t.Helper()
	page, ok := r.tt.Find(label)
	if !ok {
		r.t.Fatalf("no %q: %q", label, r.tt.Texts())
	}
	// From left of the middle: a short panel letterboxes the page (its viewport is 320 at least).
	x0, y := page.X+page.W/2-90, page.Y+page.H/2
	r.clearSent()
	r.tt.Move(x0, y)
	r.tt.Press(x0, y)
	r.settle()
	for i := 1; i <= 6; i++ {
		r.tt.Move(x0+float32(i)*30, y)
		r.repaint()
		r.settle()
	}
	r.tt.Release(x0+180, y)
	r.settle()
	return r.pointerSent()
}

// checkDrag fails unless sent is one press, moves naming the held button, and
// its release, each bound to a revision the page had during the drag (from, the
// cast before the press, to its last: Chrome paints as the drag comes in, so a
// revision can move mid-drag) and to a frame it painted.
func checkDrag(t *testing.T, where string, sent []map[string]any, from, to int) {
	t.Helper()
	got := ""
	for _, m := range sent {
		got += fmt.Sprintf("\n  %v", m)
	}
	var kinds []string
	moves := 0
	for _, m := range sent {
		kinds = append(kinds, m["t"].(string))
		rev, ok := m["revision"].(int)
		if !ok || rev < from || rev > to {
			t.Fatalf("%s: %v bound to revision %v, the page went %d → %d:%s", where, m["t"], m["revision"], from, to, got)
		}
		if _, ok := m["frameSeq"]; !ok {
			t.Fatalf("%s: %v aimed at no frame:%s", where, m["t"], got)
		}
	}
	downAt, upAt := -1, -1
	for i, k := range kinds {
		switch k {
		case "down":
			if downAt >= 0 {
				t.Fatalf("%s: pressed twice:%s", where, got)
			}
			downAt = i
		case "up":
			upAt = i
		case "move":
			if downAt >= 0 && upAt < 0 {
				if sent[i]["buttons"] != 1 {
					t.Fatalf("%s: a move during the press without buttons:1:%s", where, got)
				}
				moves++
			}
		default:
			t.Fatalf("%s: a mouse drag went up as %s:%s", where, k, got)
		}
	}
	if downAt < 0 || upAt != len(kinds)-1 || moves < 6 {
		t.Fatalf("%s: want a press, 6 held moves, then the release; got%s", where, got)
	}
}

// openSheetPage opens the card's page in its sheet, live: the page's box.
func (r *castDragRig) openSheetPage() ui.Rect {
	r.t.Helper()
	r.poll("the artifacts", func() bool { _, ok := r.tt.Find("browser: Release notes"); return ok })
	if err := r.tt.Click("browser: Release notes"); err != nil {
		r.t.Fatal(err)
	}
	r.live()
	page, _ := r.tt.Find("Release notes's page")
	return page
}

// lastSent is the newest message of kind that went up the line, or nil.
func (r *castDragRig) lastSent(kind string) map[string]any {
	got := r.src.sentOf(kind)
	if len(got) == 0 {
		return nil
	}
	return got[len(got)-1]
}

// A second quick press is the second click: Chrome selects the word (cast-input.ts · pressButton).
func TestCastDoubleClickSelectsAWord(t *testing.T) {
	r := newCastDragRig(t)
	page := r.openSheetPage()
	x, y := page.X+page.W/2, page.Y+page.H/2
	r.clearSent()
	r.tt.ClickAt(x, y)
	r.tt.ClickAt(x, y)
	r.settle()
	downs, ups := r.src.sentOf("down"), r.src.sentOf("up")
	if len(downs) != 2 || len(ups) != 2 {
		t.Fatalf("want two presses and two releases, got %v / %v", downs, ups)
	}
	if downs[1]["count"] != 2 || ups[1]["count"] != 2 {
		t.Fatalf("the second click is not counted as the second: %v / %v", downs[1], ups[1])
	}
}

// Shift held on a click extends the selection: the press carries the modifier.
func TestCastShiftClickExtends(t *testing.T) {
	r := newCastDragRig(t)
	page := r.openSheetPage()
	r.clearSent()
	r.tt.ClickAtWith(ui.Shift, page.X+page.W/2, page.Y+page.H/2)
	r.settle()
	if d := r.lastSent("down"); d == nil || d["mods"] != 8 {
		t.Fatalf("a shift-click went up without shift: %v", d)
	}
}

// THE EDIT MENU ON THE PAGE. The desktop's menu bar has Edit (shell_desktop.go ·
// RoleEditMenu), so AppKit turns ⌘C, ⌘X, ⌘A, ⌘Z, ⇧⌘Z and ⌘V into the menu's
// commands, which come to the focused page as InputCommand, never as keys. They
// go to the page as the keys a Mac's Chrome binds them to (cast-input.ts ·
// EDIT_COMMANDS), and a paste as the clipboard's words (cast-viewer.ts · paste).
func TestCastEditMenuReachesThePage(t *testing.T) {
	r := newCastDragRig(t)
	page := r.openSheetPage()
	r.tt.ClickAt(page.X+page.W/2, page.Y+page.H/2) // the page has the keyboard now
	r.settle()
	for _, tc := range []struct {
		command, key, code string
		mods               int
	}{
		{"copy", "c", "KeyC", 4},
		{"cut", "x", "KeyX", 4},
		{"selectAll", "a", "KeyA", 4},
		{"undo", "z", "KeyZ", 4},
		{"redo", "z", "KeyZ", 12},
	} {
		r.clearSent()
		r.tt.Command(tc.command)
		r.settle()
		got := r.lastSent("key")
		if got == nil || got["key"] != tc.key || got["code"] != tc.code || got["mods"] != tc.mods {
			t.Fatalf("Edit › %s went to the page as %v, want %s/%s mods %d", tc.command, got, tc.key, tc.code, tc.mods)
		}
		if got["revision"] != r.s.cast.revision {
			t.Fatalf("Edit › %s bound to revision %v, the page is at %d", tc.command, got["revision"], r.s.cast.revision)
		}
	}
	r.tt.SetClipboard("pasted words")
	r.clearSent()
	r.tt.Command("paste")
	r.settle()
	if got := r.lastSent("paste"); got == nil || got["text"] != "pasted words" {
		t.Fatalf("Edit › Paste went to the page as %v", got)
	}
}

// What the page copied after the desktop's own input comes back as t:"copy"
// (cast-viewer.ts · copyListener): it goes on this Mac's clipboard, as the
// renderer put it there (useBrowserStream.ts · msg.kind === 'copy').
func TestCastPageCopyLandsOnTheClipboard(t *testing.T) {
	r := newCastDragRig(t)
	r.openSheetPage()
	r.tt.SetClipboard("before")
	r.src.mu.Lock()
	l := r.src.lines[len(r.src.lines)-1]
	r.src.mu.Unlock()
	l.h.OnMessage(map[string]any{"t": "copy", "text": "Select these words"})
	r.poll("the page's copy on the clipboard", func() bool { return r.tt.Clipboard() == "Select these words" })
}

func TestCastDragSelectsInTheItemSheet(t *testing.T) {
	r := newCastDragRig(t)
	r.poll("the artifacts", func() bool { _, ok := r.tt.Find("browser: Release notes"); return ok })
	if err := r.tt.Click("browser: Release notes"); err != nil {
		t.Fatal(err)
	}
	r.live()
	from := r.s.cast.revision
	checkDrag(t, "item sheet", r.drag("Release notes's page"), from, r.s.cast.revision)
}

func TestCastDragSelectsInFullScreen(t *testing.T) {
	r := newCastDragRig(t)
	r.poll("the artifacts", func() bool { _, ok := r.tt.Find("browser: Release notes"); return ok })
	if err := r.tt.Click("browser: Release notes"); err != nil {
		t.Fatal(err)
	}
	r.live()
	if err := r.tt.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	r.poll("full screen", func() bool { _, ok := r.tt.Find("Exit full screen"); return ok })
	r.live()
	from := r.s.cast.revision
	checkDrag(t, "full screen", r.drag("Release notes's page"), from, r.s.cast.revision)
}

func TestCastDragSelectsUnderAnAgentsTranscript(t *testing.T) {
	r := newCastDragRig(t)
	r.poll("the fleet", func() bool {
		if ws := r.s.openWorkspace(); ws != nil {
			for _, a := range ws.Agents {
				if a.ID == "rr-checker" {
					return true
				}
			}
		}
		return false
	})
	r.s.openFull("rr-checker")
	r.s.p2ToggleAttach("rr-checker", "rr-browser")
	r.poll("the page under the transcript", func() bool { _, ok := r.tt.Find("Release notes's page"); return ok })
	r.live()
	from := r.s.cast.revision
	checkDrag(t, "agent panel", r.drag("Release notes's page"), from, r.s.cast.revision)
}
