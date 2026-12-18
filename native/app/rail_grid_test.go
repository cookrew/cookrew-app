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

func TestTheRailKeepsItsWebViewsUnderTheDesktopsCap(t *testing.T) {
	s, _, _, cancel := deepStoreAs(t, func(src *deepSource) source.Source { return cookieDeep{src} })
	defer cancel()
	native := &fakeNative{ready: true}
	s.Native = native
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
