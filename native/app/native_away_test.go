package app

import (
	"context"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// awayFileStore is a store nested in a desk's window, with one file card f1: another machine of
// the account entered there, or a room's sandbox (member). Its files show through the window's
// web views (native_away.go); native is the window's.
func awayFileStore(t *testing.T, member bool, name string, page []byte) (*Store, *fakeNative, chan func()) {
	t.Helper()
	s, native, _, updates := phoneFileStore(t, name, page, page)
	win := &Store{Native: native}
	s.dockHost, s.Native = win, win.awayNative("studio")
	if member {
		s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
	}
	return s, native, updates
}

// Owner 12-25: an artifact is the same on this Mac's own agents, on another machine's and in a
// sandbox. A file artifact showed its page here and on a phone, and only its face with Get it
// inside a machine entered in a desk's window. It shows its page there too: the bytes fetched
// here, under the machine's name, never a card agents act in; a room member's sealed.
func TestAFileArtifactShowsItsPageInsideAMachineEntered(t *testing.T) {
	page := []byte("<!doctype html><title>report</title><p>the report</p>")
	for _, tc := range []struct {
		name   string
		member bool
	}{{"another machine", false}, {"a room's sandbox", true}} {
		t.Run(tc.name, func(t *testing.T) {
			s, native, updates := awayFileStore(t, tc.member, "report.html", page)
			drawFile(s)
			if len(native.shown) != 0 {
				t.Fatalf("a page showed before its bytes came: %+v", native.shown)
			}
			(<-updates)() // the fetch answers
			drawFile(s)
			if len(native.shown) == 0 {
				t.Fatal("the file shows its face, not its page")
			}
			last := native.shown[len(native.shown)-1]
			if last.ID != "studio/f1" || !last.Away || last.Cookies != nil || last.Navigated != nil {
				t.Fatalf("the page is not kept apart from this Mac's cards: %+v", last)
			}
			if tc.member {
				if !last.Sealed || !strings.Contains(last.HTML, "Content-Security-Policy") || !strings.Contains(last.HTML, "the report") {
					t.Fatalf("a room's page is not sealed with the network off: %+v", last)
				}
			} else if last.Sealed || last.HTML != string(page) {
				t.Fatalf("the person's own machine's page was not shown as it is: %+v", last)
			}
			// No agent acts in it: never held, no step run; the person's own reads are.
			if held := s.Native.Held(); len(held) != 0 {
				t.Fatalf("another machine's file is held for agents: %+v", held)
			}
			for _, step := range []string{"eval", "click", "capture", "preview"} {
				if _, err := s.Native.Run(context.Background(), "f1", NativeOp{Op: step, Expr: "1"}); err == nil {
					t.Errorf("a %q step ran in another machine's page", step)
				}
			}
			if len(native.ran) != 0 {
				t.Fatalf("steps reached the window's web view: %v", native.ran)
			}
			if _, err := s.Native.Run(context.Background(), "f1", NativeOp{Op: "read", Expr: "1"}); err != nil || len(native.ran) != 1 || native.ran[0] != "studio/f1" {
				t.Fatalf("the person's read: %v, ran %v", err, native.ran)
			}
			if !s.pageMarks(*s.itemCard("f1")) {
				t.Error("the file's page cannot be marked though it is in the web view")
			}
		})
	}
}

// A page of that machine (a browser card) is never loaded in this window: it lives in that
// machine's Chrome, signed in there and on its network, and the cast shows it. Nor is a file of
// its disk read off this Mac's.
func TestAnotherMachinesPageStaysOnTheCast(t *testing.T) {
	for _, address := range []string{"https://docs.example/start", "http://127.0.0.1:5410/d/room", "file:///Users/me/notes.html", "about:blank"} {
		native := &fakeNative{ready: true}
		s, v := nativeStore(t, address, native)
		win := &Store{Native: native}
		s.dockHost, s.Native = win, win.awayNative("studio")
		v.native = s.nativeFor(v)
		ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
		if len(native.shown) != 0 {
			t.Errorf("%s: another machine's page was loaded in this window: %+v", address, native.shown)
		}
		if s.pageMarks(*s.itemCard("c1")) {
			t.Errorf("%s: a page on the cast offers Mark, which needs the web view", address)
		}
	}
	// Asked outright, the window's web views still load no address of that machine: only bytes
	// fetched here, or the table a ticket names on the apps host.
	native := &fakeNative{ready: true}
	away := (&Store{Native: native}).awayNative("studio")
	shows := func(card NativeCard) bool {
		shown := false
		ui.Render(func(c *ui.Context) { shown = away.Show(c, card, 300, 200, 0, false, func() {}) }, 300, 200, 1)
		return shown
	}
	for _, address := range []string{"https://example.com/", "file:///etc/hosts", "https://note.cookrew.dev/d/room", ""} {
		if shows(NativeCard{ID: "c1", URL: address}) || len(native.shown) != 0 {
			t.Fatalf("%q was loaded for another machine: %+v", address, native.shown)
		}
	}
	if !shows(NativeCard{ID: "c1", URL: ticketTable}) || len(native.shown) == 0 {
		t.Fatalf("a ticket's table was not shown: %+v", native.shown)
	}
	if last := native.shown[len(native.shown)-1]; last.ID != "studio/c1" || last.URL != ticketTable || !last.Away {
		t.Fatalf("the ticket's table was shown as %+v", last)
	}
}

// A sheet of the window over the machine entered holds its pages back, as it holds this Mac's
// own (native_held.go): the nested store has no sheet of its own to know it by.
func TestTheWindowsSheetHoldsAnEnteredMachinesPages(t *testing.T) {
	page := []byte("<p>the report</p>")
	s, native, updates := awayFileStore(t, false, "report.html", page)
	drawFile(s)
	(<-updates)()
	drawFile(s)
	if native.frozen {
		t.Fatal("held back with no sheet over the stage")
	}
	s.dockHost.nativeHeld = true
	drawFile(s)
	if !native.frozen {
		t.Fatal("the window's sheet did not hold the entered machine's page back")
	}
}

// A window with no web view (a console in a browser) gives a nested store none: its files keep their face.
func TestAWindowWithNoWebViewGivesNone(t *testing.T) {
	if got := (&Store{}).awayNative("studio"); got != nil {
		t.Fatalf("a window with no web view gave one: %T", got)
	}
}
