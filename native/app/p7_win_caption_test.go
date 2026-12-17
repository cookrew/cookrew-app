package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// W4: THE WINDOW'S BUTTONS ON WINDOWS (p7_win_caption.go). They are the
// view's, so they have names, they sit over the bar's right end over anything
// the page shows, and the bar keeps clear of them; nothing else interactive is
// under them. With no chrome (a Mac) the bar is as it was.

type winCaption struct {
	min, max, close, menu, sys int
	maximized                  bool
	full                       bool
}

func (c *winCaption) chrome() *WinChrome {
	return &WinChrome{
		Minimize:   func() { c.min++ },
		Maximize:   func() { c.max++; c.maximized = !c.maximized },
		Close:      func() { c.close++ },
		FullScreen: func() { c.full = !c.full },
		Maximized:  func() bool { return c.maximized },
		Menu:       func(x, y float32) { c.menu++ },
		SystemMenu: func(x, y float32) { c.sys++ },
	}
}

func winCaptionStore(t *testing.T, c *winCaption) *Store {
	t.Helper()
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, update: func(func()) {}}
	s.Workspace = &Workspace{Name: "Release Room"}
	if c != nil {
		s.WinChrome = c.chrome()
	}
	return s
}

func TestWinCaptionButtons(t *testing.T) {
	c := &winCaption{}
	s := winCaptionStore(t, c)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()

	right := float32(1180 - p7CaptionRoom)
	bar := ui.Rect{X: right, Y: 0, W: p7CaptionRoom, H: p7CaptionH}
	// The three buttons, in order, at the bar's right end, each 46 wide.
	for i, name := range []string{"Minimize", "Maximize", "Close"} {
		info, ok := tt.AccessByRole(ui.RoleButton, name)
		if !ok {
			t.Fatalf("no %s button: %v", name, tt.Texts())
		}
		if info.Bounds.W != p7CaptionButtonW || info.Bounds.X != right+float32(i)*p7CaptionButtonW || info.Bounds.Y != 0 {
			t.Fatalf("%s sits at %+v: the buttons take the bar's right end, 46 each", name, info.Bounds)
		}
	}
	// Nothing else interactive is under them: the bar's own controls moved left.
	for _, a := range tt.AccessAll() {
		if a.Name == "" || (a.Bounds.W == 0 && a.Bounds.H == 0) {
			continue
		}
		if a.Name == "Minimize" || a.Name == "Maximize" || a.Name == "Restore" || a.Name == "Close" {
			continue
		}
		b := a.Bounds
		if b.X < bar.X+bar.W && b.X+b.W > bar.X && b.Y < bar.Y+bar.H && b.Y+b.H > bar.Y {
			t.Fatalf("%q lies under the window's buttons: %+v", a.Name, b)
		}
	}
	// Everything the bar draws on the right moved left by their room.
	if search, ok := tt.Access("Search the board"); !ok || search.Bounds.X+search.Bounds.W != 1180-54-p7CaptionRoom {
		t.Fatalf("the search sits at %+v", search.Bounds)
	}
	if more, ok := tt.Access(s.moreButtonLabel()); !ok || more.Bounds.X+more.Bounds.W != 1180-16-p7CaptionRoom {
		t.Fatalf("the More button sits at %+v", more.Bounds)
	}

	// They do what a window's buttons do.
	tt.Click("Minimize")
	tt.Click("Close")
	if c.min != 1 || c.close != 1 {
		t.Fatalf("minimize %d, close %d", c.min, c.close)
	}
	tt.Click("Maximize")
	tt.Frame()
	if c.max != 1 || !c.maximized {
		t.Fatalf("maximize %d, maximized %v", c.max, c.maximized)
	}
	// Maximized, the middle button says Restore, and restores.
	if _, ok := tt.AccessByRole(ui.RoleButton, "Restore"); !ok {
		t.Fatal("no Restore while maximized")
	}
	tt.Click("Restore")
	tt.Frame()
	if c.maximized || c.max != 2 {
		t.Fatalf("restore: maximized %v, presses %d", c.maximized, c.max)
	}

	// The brand mark opens the app's menu; a right click on the bar opens the window's.
	tt.Click(ProductName + " menu")
	if c.menu != 1 {
		t.Fatalf("the brand mark opened the menu %d times", c.menu)
	}
	tt.RightClickAt(600, 20)
	if c.sys != 1 {
		t.Fatalf("a right click on the bar opened the system menu %d times", c.sys)
	}

	// A sheet over the page leaves them where they are, and working.
	tt.Click("Search the board")
	tt.Frame()
	if _, ok := tt.AccessByRole(ui.RoleButton, "Close"); !ok {
		t.Fatal("the board covers the window's buttons")
	}
	tt.Click("Close")
	if c.close != 2 {
		t.Fatalf("close under the board: %d", c.close)
	}

	// Full screen has no buttons at all: the bar is the page's.
	s.WinChrome.SetFullScreen(true)
	tt.CloseMenu()
	tt.Frame()
	if _, ok := tt.AccessByRole(ui.RoleButton, "Close"); ok {
		t.Fatal("the buttons stay in full screen")
	}
}

// A Mac's window (no chrome) draws the bar as it always did: no buttons of
// the window's, and the search where it was.
func TestNoWindowButtonsOnAMac(t *testing.T) {
	s := winCaptionStore(t, nil)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	for _, name := range []string{"Minimize", "Maximize", "Close"} {
		if _, ok := tt.AccessByRole(ui.RoleButton, name); ok {
			t.Fatalf("a Mac's bar has a %s button", name)
		}
	}
	if search, ok := tt.Access("Search the board"); !ok || search.Bounds.X+search.Bounds.W != 1180-54 {
		t.Fatalf("the search sits at %+v", search.Bounds)
	}
}
