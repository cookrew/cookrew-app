package app

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"
)

// The pinned panel as VS Code's editor groups, driven with the pointer as the owner does:
// a tab dragged onto another group's middle joins it as a tab, onto an edge splits it, and
// out of the panel floats as a window. COOKREW_PINNED_FRAMES=<dir> writes each step's frame.

func pdUIStore(t *testing.T) (*Store, *ui.Tester) {
	t.Helper()
	s := railPipStore(t)
	s.Activity = nil
	tt := ui.NewTester(s.View, 1280, 800)
	tt.SetPreferences(ui.Preferences{TextScale: 1})
	tt.Frame()
	tt.Frame()
	return s, tt
}

func pdShot(t *testing.T, tt *ui.Tester, name string) {
	if dir := os.Getenv("COOKREW_PINNED_FRAMES"); dir != "" {
		writePNG(t, filepath.Join(dir, name+".png"), tt.Image())
	}
}

// pdDrag presses at from, moves in steps to to and lets go, a frame between each.
func pdDrag(tt *ui.Tester, from, _ ui.Rect, tx, ty float32) {
	x0, y0 := from.X+from.W/2, from.Y+from.H/2
	tt.Press(x0, y0)
	tt.Frame()
	const steps = 6
	for i := 1; i <= steps; i++ {
		f := float32(i) / steps
		tt.Move(x0+(tx-x0)*f, y0+(ty-y0)*f)
		tt.Frame()
	}
	if pdBeforeRelease != nil {
		pdBeforeRelease()
	}
	tt.Release(tx, ty)
	tt.Frame()
	tt.Frame()
}

// pdBeforeRelease, when set, runs with the tab still held over its drop (a test's frame of the preview).
var pdBeforeRelease func()

// pdOff is the stage's top left in the window: the groups' geometry is the stage's.
func pdOff(t *testing.T, s *Store, tt *ui.Tester) (float32, float32) {
	t.Helper()
	r := pdFind(t, tt, "Resize the pinned rail")
	p := s.rail.pd.panel
	return r.X + 3 - float32(p.x), r.Y - float32(p.y)
}

// pdMid is the middle of group i's body, in the window.
func pdMid(t *testing.T, s *Store, tt *ui.Tester, i int) (float32, float32) {
	ox, oy := pdOff(t, s, tt)
	g := s.rail.pd.groups[i].box
	return ox + float32(g.X+g.W/2), oy + float32(g.Y+pdTabH+(g.H-pdTabH)/2)
}

// pdTabRect is tab id's box in the window.
func pdTabRect(t *testing.T, s *Store, tt *ui.Tester, id string) ui.Rect {
	t.Helper()
	ox, oy := pdOff(t, s, tt)
	for _, h := range s.rail.pd.groups {
		if i := slices.Index(h.box.Node.Tabs, id); i >= 0 {
			tw := pdTabW(len(h.box.Node.Tabs), h.tabRoom)
			return ui.Rect{X: ox + float32(h.box.X+float64(i)*tw), Y: oy + float32(h.box.Y), W: float32(tw) - 22, H: pdTabH}
		}
	}
	t.Fatalf("no tab %s", id)
	return ui.Rect{}
}

func pdFind(t *testing.T, tt *ui.Tester, label string) ui.Rect {
	t.Helper()
	r, ok := tt.Find(label)
	if !ok {
		t.Fatalf("no %q on screen; texts: %v", label, tt.Texts())
	}
	return r
}

func TestPinnedTabsDragIntoGroupsSplitsAndWindows(t *testing.T) {
	s, tt := pdUIStore(t)
	pdShot(t, tt, "0-stacked")
	l := s.pdNow(false)
	if l.Root.Dir != pdCol || len(l.Root.Kids) != 4 {
		t.Fatalf("default: four groups one under another, got %+v", l.Root)
	}
	// Swarm dropped on Board's middle: a tab of Board's group.
	mx, my := pdMid(t, s, tt, 0)
	pdDrag(tt, pdTabRect(t, s, tt, "b2"), ui.Rect{}, mx, my)
	pdShot(t, tt, "1-tabbed")
	l = s.pdNow(false)
	if got := l.Root.Kids[0].Tabs; !slices.Equal(got, []string{"b1", "b2"}) {
		t.Fatalf("Board's group after the drop: %v (%+v)", got, l.Root)
	}

	// Notes dropped on the right edge of Board's group: side by side.
	ox, _ := pdOff(t, s, tt)
	g := s.rail.pd.groups[0].box
	_, my = pdMid(t, s, tt, 0)
	pdBeforeRelease = func() {
		pdShot(t, tt, "2-split-right-preview")
		if d := s.rail.tab; d == nil || !d.started {
			t.Errorf("no drag under way before the release: %+v", d)
		}
	}
	pdDrag(tt, pdTabRect(t, s, tt, "b3"), ui.Rect{}, ox+float32(g.X+g.W-6), my)
	pdBeforeRelease = nil
	pdShot(t, tt, "2-split-right")
	l = s.pdNow(false)
	if first := l.Root.Kids[0]; first.Dir != pdRow || len(first.Kids) != 2 || !slices.Equal(first.Kids[1].Tabs, []string{"b3"}) {
		t.Fatalf("not split right: %+v", l.Root)
	}
	if pw := s.railPanelW(1280); pw < 2*pdGroupMinW {
		t.Fatalf("the panel stayed %v wide for two columns", pw)
	}

	// Console dragged out over the crew: a window of its own.
	pdDrag(tt, pdTabRect(t, s, tt, "b4"), ui.Rect{}, 300, 300)
	pdShot(t, tt, "3-floated")
	l = s.pdNow(false)
	if len(l.Floats) != 1 || !slices.Equal(l.Floats[0].Root.Tabs, []string{"b4"}) {
		t.Fatalf("not floated: %+v", l.Floats)
	}
	if slices.Contains(pdTabsOf(l.Root), "b4") {
		t.Fatal("the floated card is still in the panel")
	}
	// Kept: the prefs hold the layout for this workspace.
	if s.railPrefOf(s.railWorkspace()).Layout == nil {
		t.Fatal("the layout was not kept")
	}

	// Its ⇲ docks it back.
	if err := tt.Click("Dock the window back into the panel"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	pdShot(t, tt, "4-docked")
	if l = s.pdNow(false); len(l.Floats) != 0 || !slices.Contains(pdTabsOf(l.Root), "b4") {
		t.Fatalf("not docked back: %+v", l)
	}
}

func TestPinnedTabClickShowsIt(t *testing.T) {
	s, tt := pdUIStore(t)
	mx, my := pdMid(t, s, tt, 0)
	pdDrag(tt, pdTabRect(t, s, tt, "b2"), ui.Rect{}, mx, my)
	if a := s.pdNow(false).Root.Kids[0].Active; a != "b2" {
		t.Fatalf("the dropped tab is not shown: %s", a)
	}
	r := pdTabRect(t, s, tt, "b1")
	tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	if a := s.pdNow(false).Root.Kids[0].Active; a != "b1" {
		t.Fatalf("a click on Board's tab did not show it: %s", a)
	}
	if s.rail.tab != nil {
		t.Fatalf("a click left a drag behind: %+v", s.rail.tab)
	}
}
