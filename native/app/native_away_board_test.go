package app

import (
	"context"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// farSource is a machine reached from another (source.Remote): it carries a card's cookies, and
// its loopback pages (source.MacLoopback), which is how a phone shows a page of its Mac.
type farSource struct{ cookieSource }

func (*farSource) Loopback(context.Context, int, source.LoopRequest) (source.LoopAnswer, error) {
	return source.LoopAnswer{Status: 200}, nil
}

// boardOn is a store with one browser card at url, read as kind's machine is, its web views
// wired as that kind's are (p6_machine_guest.go · openGuest, p6_room_app.go, native_pages_phone.go);
// native is the window's (the phone's).
func boardOn(t *testing.T, kind, url string) (*Store, *castView, *fakeNative) {
	t.Helper()
	native := &fakeNative{ready: true}
	s, _, _ := cursorPage(t)
	far := &farSource{cookieSource{Source: s.src}}
	s.ctx, s.update = context.Background(), func(fn func()) { fn() }
	win := &Store{Native: native}
	switch kind {
	case sourceOwn:
		s.src, s.Native = &far.cookieSource, native
	case sourceRemote:
		s.src, s.dockHost, s.Native = far, win, win.awayNativeOwn("studio")
		s.p6.guestIn = true
	case sourceSandbox:
		s.src, s.dockHost, s.Native = far, win, win.awayNative("sbx-1")
		s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
	case sourcePhone:
		s.src, s.Native = far, &phoneNative{fakeNative: fakeNative{ready: true}}
	default:
		t.Fatalf("no such kind of machine: %q", kind)
	}
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "c1", Kind: "browser", Name: "TODO", URL: url, Pinned: true})
	v := &castView{id: "c1", open: true, line: p3QuietLine{}, w: cursorPageW, h: cursorPageH}
	v.native = s.nativeFor(v)
	return s, v, native
}

func drawBoardPage(s *Store, v *castView) {
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
}

// Owner 12-25: 「在a设备中访问b设备，查看coboard还是使用原生视图…目前不是原生视图，而是一个远程浏览器。
// 要类似于手机上访问」. Inside another machine of the account entered in this window, its coboard
// was the cast of that machine's Chrome: a picture, a round trip behind, its text not the
// window's. It is the page itself now, in the window's web view, reached over the line to that
// machine as a phone reaches a page of its Mac. A room's sandbox is another person's machine:
// its loopback is not a member's, and its board stays the cast.
func TestAnotherMachinesCoboardIsItsPageInThisWindow(t *testing.T) {
	const board = "http://127.0.0.1:44247/d/my-workspace"
	t.Run(sourceOwn, func(t *testing.T) {
		s, v, native := boardOn(t, sourceOwn, board)
		drawBoardPage(s, v)
		if len(native.shown) == 0 || native.shown[0].ID != "c1" || native.shown[0].Away || native.shown[0].Reach != nil || native.shown[0].Cookies == nil {
			t.Fatalf("this machine's own board is not its own card's page, loaded as it is: %+v", native.shown)
		}
	})
	t.Run(sourceRemote, func(t *testing.T) {
		s, v, native := boardOn(t, sourceRemote, board)
		if !s.nativeShows(board) {
			t.Fatal("the machine's board is left to the cast")
		}
		drawBoardPage(s, v)
		if len(native.shown) == 0 {
			t.Fatalf("the board did not show as a page: %+v", native.shown)
		}
		got := native.shown[0]
		// That machine's own address, served here over the line to it; kept apart from this Mac's cards.
		if got.URL != board || got.Reach != source.MacLoopback(s.src.(*farSource)) {
			t.Fatalf("the page is not that machine's, over the line to it: %+v", got)
		}
		if got.ID != "studio/c1" || !got.Away || got.Cookies != nil || got.Navigated != nil || got.Sealed {
			t.Fatalf("the page is not kept apart from this Mac's cards: %+v", got)
		}
		if held := s.Native.Held(); len(held) != 0 {
			t.Fatalf("another machine's board is held for this Mac's agents: %+v", held)
		}
		if _, err := s.Native.Run(context.Background(), "c1", NativeOp{Op: "click"}); err == nil {
			t.Fatal("an agent's step ran in another machine's board")
		}
	})
	t.Run("a board that could not load", func(t *testing.T) {
		// The line dropped, the key was refused: the cast of that machine's Chrome, as before, not a dead page.
		s, v, native := boardOn(t, sourceRemote, board)
		drawBoardPage(s, v)
		native.failed = "no line to this page's machine"
		asked := len(native.shown)
		drawBoardPage(s, v)
		if len(native.shown) != asked {
			t.Fatalf("a board that could not load is still asked of the web view: %d then %d", asked, len(native.shown))
		}
		// This Mac's own card never gives way to the cast (owner 12-07): it says why over its page.
		own, ov, onative := boardOn(t, sourceOwn, board)
		onative.failed = "could not connect"
		drawBoardPage(own, ov)
		if len(onative.shown) == 0 {
			t.Fatal("this machine's own board gave way to the cast")
		}
	})
	t.Run("another machine's other pages", func(t *testing.T) {
		// Its Chrome's pages are signed in there and on its network; a port it does not forward is not asked for.
		for _, url := range []string{"https://github.com/cookrew", "http://127.0.0.1:5173/", "http://127.0.0.1:80/d/x", "https://note.cookrew.dev/d/x", "file:///tmp/a.html", "http://127.0.0.1:44247/d/x/agents.txt"} {
			s, v, native := boardOn(t, sourceRemote, url)
			drawBoardPage(s, v)
			if s.nativeShows(url) || len(native.shown) != 0 {
				t.Errorf("%s loaded in this window: %+v", url, native.shown)
			}
		}
	})
	t.Run(sourceSandbox, func(t *testing.T) {
		s, v, native := boardOn(t, sourceSandbox, board)
		drawBoardPage(s, v)
		if s.nativeShows(board) || len(native.shown) != 0 {
			t.Fatalf("a room's board was asked of its owner's loopback: %+v", native.shown)
		}
	})
	t.Run(sourcePhone, func(t *testing.T) {
		// The phone's way, which this follows: the Mac's page until asked, then the phone's own web view.
		s, v, _ := boardOn(t, sourcePhone, board)
		phone := s.Native.(*phoneNative)
		drawBoardPage(s, v)
		if len(phone.shown) != 0 {
			t.Fatalf("a phone opened its browser unasked: %+v", phone.shown)
		}
		s.setPhonePage("c1", true)
		drawBoardPage(s, v)
		if len(phone.shown) == 0 || phone.shown[0].URL != board || phone.shown[0].Cookies == nil {
			t.Fatalf("the phone's browser did not open the board: %+v", phone.shown)
		}
	})
	t.Run("a window with no web view", func(t *testing.T) {
		if got := (&Store{}).awayNativeOwn("studio"); got != nil {
			t.Fatalf("a console in a browser got web views: %T", got)
		}
	})
}
