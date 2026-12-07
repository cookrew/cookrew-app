package app

import (
	"context"
	"path/filepath"
	"slices"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The rail as a grid (owner 2026-12-07): every pinned card at once, live where
// it can be, moved by its grip, and a foot that opens the other artifacts.

// cookieDeep is the deep fixture as the desktop's source: one that carries a card's cookies.
type cookieDeep struct{ *deepSource }

func (cookieDeep) CardCookies(context.Context, string) ([]source.CardCookie, error) { return nil, nil }
func (cookieDeep) SaveCardCookies(context.Context, string, []source.CardCookie) error {
	return nil
}

// addBrowser puts another web page on the canvas, pinned.
func addBrowser(s *Store, id, name, url string) {
	s.Workspace.Nodes = append(slices.Clone(s.Workspace.Nodes), Card{ID: id, Kind: "browser", Name: name, URL: url, Pinned: true})
}

// shownCount is how many times each card was asked into a web view.
func shownCount(f *fakeNative) map[string]int {
	out := map[string]int{}
	for _, c := range f.shown {
		out[c.ID]++
	}
	return out
}

// On a Mac every pinned browser shows in its own web view, each asked once a
// frame; the front one keeps the app's one cast under it, the rest open none.
func TestEveryPinnedBrowserShowsInItsOwnWebView(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	native := &fakeNative{ready: true}
	s.src, s.Native = cookieDeep{src}, native
	pinCard(t, s, "rr-browser")
	pinCard(t, s, "rr-note")
	addBrowser(s, "rr-docs", "Docs", "https://docs.example/start")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	pump("the front page", func() bool { return s.cast != nil })
	native.shown = nil
	tt.Frame()
	got := shownCount(native)
	if got["rr-browser"] != 1 || got["rr-docs"] != 1 || len(got) != 2 {
		t.Fatalf("web views asked a frame: %v", got)
	}
	if s.cast == nil || s.cast.id != "rr-browser" || s.railCast != s.cast {
		t.Fatalf("the front page does not hold the rail's cast: %+v", s.cast)
	}
	for _, nc := range native.shown {
		if nc.Cookies == nil || nc.Navigated == nil || nc.URL == "" {
			t.Errorf("%s has no cookies, follow or page: %+v", nc.ID, nc)
		}
	}
	// A link followed in the second web view becomes that card's page.
	for _, nc := range native.shown {
		if nc.ID == "rr-docs" {
			nc.Navigated("https://docs.example/next")
		}
	}
	if c := s.itemCard("rr-docs"); c.URL != "https://docs.example/next" {
		t.Errorf("the card did not follow its web view: %s", c.URL)
	}
	railTarget(t, tt, "Pinned: release-checklist")
}

// Without web views (the console, a phone) the front page streams and the
// others are thumbs a tap makes live: never a stream each.
func TestWithoutWebViewsTheOtherBrowsersAreThumbs(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	addBrowser(s, "rr-docs", "Docs", "https://docs.example/start")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	pump("the front page", func() bool { return s.cast != nil })
	tt.Frame()
	if s.cast.id != "rr-browser" {
		t.Fatalf("the cast is %s's", s.cast.id)
	}
	wake := railTarget(t, tt, "Show Docs live here")
	clickCentre(tt, wake)
	if s.cast == nil || s.cast.id != "rr-docs" {
		t.Fatalf("the tapped thumb did not take the cast: %+v", s.cast)
	}
	railTarget(t, tt, "Show Release notes live here")
}

// Up to railNativeMax web views at once: the desktop keeps six, and more
// would close and reopen each other every frame.
func TestTheRailKeepsItsWebViewsUnderTheDesktopsCap(t *testing.T) {
	s, src, _, cancel := deepStore(t)
	defer cancel()
	native := &fakeNative{ready: true}
	s.src, s.Native = cookieDeep{src}, native
	for i := 0; i < railNativeMax+2; i++ {
		addBrowser(s, "rr-x"+string(rune('a'+i)), "Page "+string(rune('A'+i)), "https://x.example/"+string(rune('a'+i)))
	}
	draws := s.railCellDraws(s.railCards(), deskRail, 560, 868)
	live := 0
	for _, d := range draws {
		if d.front || d.native {
			live++
		}
	}
	if live != railNativeMax {
		t.Fatalf("%d of %d pages may be live at once, want %d", live, len(draws), railNativeMax)
	}
}

// The order is the workspace's, kept in the prefs file; a move left, right,
// up or down lands the card in that slot.
func TestTheRailOrderMovesAndIsKept(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	prefs := filepath.Join(t.TempDir(), "shell-prefs.json")
	s.KeepShellPrefsAt(prefs)
	pinCard(t, s, "rr-note")
	pinCard(t, s, "rr-browser")
	pinCard(t, s, "rr-screen")
	pinCard(t, s, "rr-phone")
	order := func() []string { return cardIDs(s.railCards()) }
	start := order()
	if !slices.Equal(start, []string{"rr-note", "rr-browser", "rr-screen", "rr-phone"}) {
		t.Fatalf("the canvas's order is %v", start)
	}
	// Grid: rr-note rr-browser / rr-screen rr-phone. rr-note right one slot.
	steps := []struct {
		id   string
		key  ui.Key
		want []string
	}{
		{"rr-note", ui.KeyRight, []string{"rr-browser", "rr-note", "rr-screen", "rr-phone"}},
		{"rr-note", ui.KeyDown, []string{"rr-browser", "rr-screen", "rr-phone", "rr-note"}},
		{"rr-note", ui.KeyLeft, []string{"rr-browser", "rr-screen", "rr-note", "rr-phone"}},
		{"rr-note", ui.KeyUp, []string{"rr-note", "rr-browser", "rr-screen", "rr-phone"}},
		{"rr-note", ui.KeyUp, []string{"rr-note", "rr-browser", "rr-screen", "rr-phone"}},
	}
	for _, st := range steps {
		slot := slices.Index(order(), st.id)
		to, ok := railKeySlot(slot, 2, st.key)
		if !ok {
			t.Fatalf("%v is not a move", st.key)
		}
		s.moveRailCard(st.id, to)
		if got := order(); !slices.Equal(got, st.want) {
			t.Fatalf("after %v: %v, want %v", st.key, got, st.want)
		}
	}
	s.moveRailCard("rr-phone", 0)
	again := &Store{}
	again.KeepShellPrefsAt(prefs)
	if got := again.railPrefOf("demo-ws").Order; !slices.Equal(got, []string{"rr-phone", "rr-note", "rr-browser", "rr-screen"}) {
		t.Fatalf("the prefs file kept %v", got)
	}
	// A card pinned later comes after the moved ones; one unpinned drops out.
	s.itemCard("rr-screen").Pinned = false
	addBrowser(s, "rr-docs", "Docs", "https://docs.example/start")
	if got := order(); !slices.Equal(got, []string{"rr-phone", "rr-note", "rr-browser", "rr-docs"}) {
		t.Fatalf("after unpin and pin: %v", got)
	}
}

func TestRailMovedAndSlotAtArePure(t *testing.T) {
	ids := []string{"a", "b", "c"}
	if got := railMoved(ids, "a", 9); !slices.Equal(got, []string{"b", "c", "a"}) || !slices.Equal(ids, []string{"a", "b", "c"}) {
		t.Fatalf("moved %v, the list now %v", got, ids)
	}
	if railMoved(ids, "z", 0) != nil {
		t.Fatal("moved a card that is not in the rail")
	}
	// 3 cards in 2 columns of a 400×600 grid: two rows of 300.
	for _, tc := range []struct {
		x, y float32
		want int
	}{{10, 10, 0}, {390, 10, 1}, {10, 590, 2}, {390, 590, 2}, {-50, -50, 0}, {900, 900, 2}} {
		if got := railSlotAt(tc.x, tc.y, 3, 2, 400, 600); got != tc.want {
			t.Errorf("(%v,%v) is slot %d, want %d", tc.x, tc.y, got, tc.want)
		}
	}
}

// Dragging a grip into the other column and a row down moves its card there,
// written once as it lands; its arrow keys move it too.
func TestDraggingACellsGripMovesItsCard(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	prefs := filepath.Join(t.TempDir(), "shell-prefs.json")
	s.KeepShellPrefsAt(prefs)
	pinCard(t, s, "rr-note")
	pinCard(t, s, "rr-browser")
	pinCard(t, s, "rr-screen")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	grip, ok := tt.AccessByRole(ui.RoleButton, "Move release-checklist")
	if !ok || !grip.Focusable || grip.Bounds.W <= 0 {
		t.Fatalf("no focusable grip: %+v (%q)", grip, tt.Texts())
	}
	target := railTarget(t, tt, "Pinned: Main display") // slot 2: the second row's left
	browser := railTarget(t, tt, "Pinned: Release notes")
	if browser.X <= target.X || browser.Y >= target.Y {
		t.Fatalf("not two columns: browser %v, screen %v", browser, target)
	}
	x, y := grip.Bounds.X+grip.Bounds.W/2, grip.Bounds.Y+grip.Bounds.H/2
	tx, ty := browser.X+browser.W/2, target.Y+target.H/2 // the right column, the second row
	tt.Press(x, y)
	tt.Frame()
	tt.Move(tx, ty)
	tt.Frame()
	if m := s.rail.move; m == nil || m.id != "rr-note" || m.slot != 2 {
		t.Fatalf("the drag in flight: %+v", m)
	}
	tt.Release(tx, ty)
	tt.Frame()
	if got := cardIDs(s.railCards()); !slices.Equal(got, []string{"rr-browser", "rr-screen", "rr-note"}) {
		t.Fatalf("dropped at the second row's right: %v", got)
	}
	if s.rail.move != nil {
		t.Fatal("the drag outlived its drop")
	}
	again := &Store{}
	again.KeepShellPrefsAt(prefs)
	if got := again.railPrefOf("demo-ws").Order; !slices.Equal(got, []string{"rr-browser", "rr-screen", "rr-note"}) {
		t.Fatalf("the drop was not kept: %v", got)
	}
	tt.Frame()
	tt.Frame()
	for i := 0; i < 300 && !tt.Focused("Move release-checklist"); i++ {
		tt.Key(0, ui.KeyTab)
		tt.Frame()
	}
	if !tt.Focused("Move release-checklist") {
		t.Fatal("Tab never reaches the grip")
	}
	tt.Key(0, ui.KeyUp)
	tt.Frame()
	if got := cardIDs(s.railCards()); !slices.Equal(got, []string{"rr-note", "rr-browser", "rr-screen"}) {
		t.Fatalf("Up from the second row: %v", got)
	}
}

// The foot opens the workspace's artifacts, saying how many the rail does not show.
func TestTheRailFootOpensTheArtifacts(t *testing.T) {
	for _, size := range [][2]int{{1440, 900}, {390, 844}} {
		s, _, _, cancel := deepStore(t)
		pinCard(t, s, "rr-note")
		pinCard(t, s, "rr-browser")
		tt := ui.NewTester(s.View, size[0], size[1])
		tt.SetPreferences(ui.Preferences{ReduceMotion: true})
		tt.Frame()
		tt.Frame()
		if size[0] < 700 {
			clickCentre(tt, railButton(t, tt, "Open the pinned Release notes and 1 more"))
		}
		n := s.railMoreCount()
		ids, _, _ := s.itemDeck()
		if n != len(ids)-2 || n <= 0 {
			t.Fatalf("%d more of %d artifacts", n, len(ids))
		}
		foot := railButton(t, tt, railMoreLabel(n))
		if size[0] < 700 && (foot.W < pinTapMin || foot.H < pinTapMin-2) {
			t.Errorf("the phone's foot is %v, under a thumb's target", foot)
		}
		clickCentre(tt, foot)
		if s.stop != StopArtifacts || s.rail.sheet != "" {
			t.Errorf("%d: the foot left stop %v, sheet %q", size[0], s.stop, s.rail.sheet)
		}
		cancel()
	}
	if railMoreLabel(0) != "More artifacts" || railMoreLabel(1) != "+ 1 more artifact" || railMoreLabel(4) != "+ 4 more artifacts" {
		t.Error("the foot's words")
	}
}
