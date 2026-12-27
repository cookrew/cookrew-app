package app

import (
	"context"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A page's card on the fixture: a second tab and its strip, a tab picked and
// closed, an address typed, full screen and Esc out of it, and a finger's tap
// and swipe reaching the page as touches.
func TestBrowserChromeAndTouch(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*10*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopArtifacts}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
				// All that waits, as the app does between frames: one a frame, and slow frames (-race)
				// never came to the page's own messages behind the rest.
				for len(updates) > 0 {
					(<-updates)()
				}
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	lastPatch := func() map[string]any {
		src.mu.Lock()
		defer src.mu.Unlock()
		if len(src.patches) == 0 {
			return nil
		}
		return src.patches[len(src.patches)-1]
	}
	patched := func(n int) func() bool {
		return func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.patches) >= n }
	}

	poll("the artifacts", func() bool { return s.Workspace != nil })
	id := ""
	for _, n := range s.Workspace.Nodes {
		if n.Kind == "browser" && len(n.Tabs) < 2 {
			id = n.ID
			break
		}
	}
	if id == "" {
		t.Fatal("no browser in the fixture")
	}
	s.openItem(id)
	poll("the page", func() bool { return s.cast != nil && s.cast.frame != nil })
	first := activeBrowserTab(*s.itemCard(id))

	// A second tab, as an agent's page opens one (the head has no New tab: owner 12-20): the
	// card shows it at once, and the strip stands with it. One tab has no strip.
	if _, ok := tt.Find("Close tab"); ok {
		t.Fatalf("a strip for one tab: %q", tt.Texts())
	}
	if _, ok := tt.Find("New tab"); ok {
		t.Fatalf("the head still offers New tab: %q", tt.Texts())
	}
	blank := CardTab{ID: "tab-blank", URL: "about:blank"}
	s.patchBrowser(id, map[string]any{"tabs": append(browserTabs(*s.itemCard(id)), blank), "activeTabId": blank.ID, "url": blank.URL})
	poll("the new tab", patched(1))
	poll("the strip", func() bool { _, ok := tt.Find("Close tab"); return ok && tt.HasText("blank") })

	// An address typed is resolved before the tab goes there.
	must(tt.Click("Address: about:blank"))
	poll("the field", func() bool { _, ok := tt.Find("Address"); return ok })
	tt.Key(ui.Cmd, ui.KeyA)
	tt.Type("Example.com/docs")
	tt.Key(0, ui.KeyEnter)
	poll("the navigation", patched(2))
	p := lastPatch()
	if p["url"] != "https://example.com/docs" {
		t.Fatalf("navigate patch %v", p)
	}
	poll("the title row", func() bool { return tt.HasText("example.com/docs") && !s.browser.editing })

	// The first tab again, then one of the two closed: the strip goes with it.
	must(tt.Click(first.URL))
	poll("the switch", patched(3))
	if p = lastPatch(); p["activeTabId"] != first.ID {
		t.Fatalf("select patch %v", p)
	}
	must(tt.Click("Close tab"))
	poll("the close", patched(4))
	if p = lastPatch(); len(p["tabs"].([]CardTab)) != 1 {
		t.Fatalf("close patch %v", p)
	}
	tt.Frame()
	if _, ok := tt.Find("Close tab"); ok {
		t.Fatalf("one tab kept its strip: %q", tt.Texts())
	}

	// Full screen covers the window; Esc leaves it and stays on the page.
	must(tt.Click("Full screen"))
	poll("full screen", func() bool { _, ok := tt.Find("Exit full screen"); return ok })
	r, ok := tt.Find(s.itemCard(id).Name + "'s page")
	if !ok || r.W < 1100 || r.H < 650 {
		t.Fatalf("full page %v %v", r, ok)
	}
	tt.Key(0, ui.KeyEscape)
	poll("out of full screen", func() bool { _, ok := tt.Find("Full screen"); return ok })
	if s.item != id {
		t.Fatal("Esc left the page too")
	}

	// A finger: a tap is touchstart+touchend, a swipe moves between them; no mouse.
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse})
	// Closing a tab put the other in front: its own stream, drivable once it paints.
	poll("the open tab's page", func() bool { return s.cast != nil && s.cast.canDrive() })
	r, _ = tt.Find(s.itemCard(id).Name + "'s page")
	src.mu.Lock()
	src.sentCast = nil
	src.mu.Unlock()
	cx, cy := r.X+r.W/2, r.Y+r.H/2
	// A device's window sends a finger twice: as a touch, and as the press
	// and scroll its backend makes of it (Tester.TouchDown, Tester.FingerDown).
	down := func(id uint64, x, y float32) { tt.TouchDown(id, x, y); tt.FingerDown(x, y); tt.Frame() }
	move := func(id uint64, x, y float32) { tt.TouchMove(id, x, y); tt.FingerMove(x, y); tt.Frame() }
	up := func(id uint64, x, y float32) { tt.TouchUp(id, x, y); tt.FingerUp(x, y); tt.Frame() }
	down(1, cx, cy)
	up(1, cx, cy)
	tt.Frame()
	down(2, cx, cy+100)
	for i := 1; i <= 3; i++ {
		move(2, cx, cy+100-float32(i)*60)
	}
	up(2, cx, cy-80)
	tt.Frame()
	src.mu.Lock()
	sent := append([]map[string]any(nil), src.sentCast...)
	src.mu.Unlock()
	var kinds []string
	for _, m := range sent {
		k, _ := m["t"].(string)
		// "stats" is the view's own report, every castStatsEvery: on a slow run one falls in here.
		if k == "viewport-offer" || k == "painted" || k == "stats" {
			continue
		}
		kinds = append(kinds, k)
		if m["revision"] != 3 || m["frameSeq"] != 1 {
			t.Fatalf("unbound touch %v", m)
		}
	}
	want := []string{"touchstart", "touchend", "touchstart", "touchmove", "touchmove", "touchmove", "touchend"}
	if len(kinds) != len(want) {
		t.Fatalf("touches %v (%v)", kinds, sent)
	}
	for i := range want {
		if kinds[i] != want[i] {
			t.Fatalf("touches %v", kinds)
		}
	}
}
