package app

import (
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

const heroTail = " active. Next active agent"

// heroLabel is the phone's Active card's name: "<agent>, <i> of <n> active. Next active agent".
func heroLabel(tt *ui.Tester) string {
	for _, n := range tt.AccessAll() {
		if strings.HasSuffix(n.Name, heroTail) {
			return n.Name
		}
	}
	return ""
}

func TestSorbetHeroStaysWhenPhoneHasLessRoom(t *testing.T) {
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt.SetSize(390, 844)
	atRest(t, s, tt)
	full, ok := tt.Find(heroLabel(tt))
	if !ok {
		t.Fatal("no Active card before opening the tools")
	}

	s.pr.toolsSet, s.pr.toolsSaved = true, true
	settle(tt)
	label := heroLabel(tt)
	compact, ok := tt.Find(label)
	if !s.pr.trayUp || !ok || compact.H >= full.H || tt.HasText("3 ACTIVE") {
		t.Fatalf("the tools should leave a compact Active card: tray=%v, card=%q (%+v)", s.pr.trayUp, label, compact)
	}
	shot(t, tt, "active-compact-tools.png")
	must(t, tt.Click(label))
	settle(tt)
	if next := heroLabel(tt); next == "" || next == label {
		t.Fatalf("the compact card did not switch agents: %q -> %q", label, next)
	}

	s.pr.toolsSaved = false
	tt.SetSize(390, 540)
	settle(tt)
	shortLabel := heroLabel(tt)
	short, ok := tt.Find(shortLabel)
	if !ok || short.H >= full.H || s.pr.trayUp || tt.HasText("3 ACTIVE") {
		t.Fatalf("a short window should keep the compact card without tools: tray=%v, card=%q (%+v)", s.pr.trayUp, shortLabel, short)
	}
}

func TestHeroInViewTakesTheMostShown(t *testing.T) {
	feed := []FleetAgent{{ID: "a"}, {ID: "b"}, {ID: "c"}}
	rowH := map[string]float32{"a": 300, "b": 100, "c": 500}
	// a 0–300, b 310–410, c 420–920
	cases := []struct {
		at, view float64
		want     string
	}{
		{0, 400, "a"},
		{250, 400, "c"},  // a 50, b 100, c 230
		{280, 140, "b"},  // a 20, b 100, c 0
		{600, 400, "c"},  // the foot
		{0, 0, "a"},      // no view measured yet: the first
		{2000, 400, "c"}, // past the end: the nearest row
		{-50, 400, "a"},  // the bounce above the top
	}
	for _, tc := range cases {
		if got := heroInView(feed, rowH, tc.at, tc.view); got != tc.want {
			t.Errorf("at %v view %v: %q, want %q", tc.at, tc.view, got, tc.want)
		}
	}
	if got := heroInView(nil, rowH, 0, 400); got != "" {
		t.Errorf("an empty feed named %q", got)
	}
	if got := heroAgents([]FleetAgent{{ID: "a"}, {ID: "b"}, {ID: "a"}}); len(got) != 2 {
		t.Errorf("an agent twice in the feed counts twice: %+v", got)
	}
}

// OWNER 12-18: 「active那个大字现在没任何作用，考虑把他做成把当前滑到的窗口的agent以及name置顶，点击可以做不同
// active agent之间的切换」 — the card names the agent in view; a press brings the next one up.
func TestChatPhoneHeroSwitches(t *testing.T) {
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	s.p6.faceAt = func() float64 { return 0 }
	tt.SetSize(390, 844)
	atRest(t, s, tt)
	shot := func(name string) {
		dir := os.Getenv("PHONE_SHOT")
		if dir == "" {
			return
		}
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	first := heroLabel(tt)
	if first == "" || tt.HasText("Active") {
		t.Fatalf("the card does not name an agent: %q", tt.Texts())
	}
	shot("hero-0.png")
	seen := map[string]bool{first: true}
	label := first
	for i := 1; i <= 3; i++ {
		must(t, tt.Click(label))
		settle(tt)
		next := heroLabel(tt)
		if next == label {
			t.Fatalf("press %d did not move on from %q", i, label)
		}
		if s.hero.pick == "" {
			t.Fatalf("press %d: no agent brought up", i)
		}
		shot("hero-" + string(rune('0'+i)) + ".png")
		seen[next] = true
		label = next
	}
	if len(seen) != 3 || label != first {
		t.Fatalf("three presses did not go round the three: %v, back at %q", seen, label)
	}
	// Scrolling the feed by hand lets the card follow the feed again.
	s.chatScroll.Y = 0
	settle(tt)
	if s.hero.pick != "" && s.heroAt() > 2 {
		t.Fatalf("the press outlived a scroll: %+v", s.hero)
	}
}
