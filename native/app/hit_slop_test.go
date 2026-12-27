package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// underAFinger makes the app a phone's for one test: a finger is what presses.
func underAFinger(t *testing.T) {
	t.Helper()
	was := phoneOS
	phoneOS = true
	t.Cleanup(func() { phoneOS = was })
}

// A key reaches as far as the device's floor and no further than the free space it is given;
// a key as large as the floor reaches nowhere.
func TestHitSlopReachesTheFloorOfTheDevice(t *testing.T) {
	var got [5]slop
	view := func(c *ui.Context) {
		got = [5]slop{hitSlop(c, 26, 26, 20, 20), hitSlop(c, 26, 26, 1, 20), hitSlop(c, 18, 30, 20, 20), hitSlop(c, 60, 44, 20, 20), hitSlop(c, 21, 23, 20, 20)}
		ui.Box(c).Size(10, 10)
	}
	ui.NewTester(view, 100, 100).Frame()
	// A half point is a whole one: 21 by 23 reaches 2 and 1, not 1.5 and 0.5.
	if want := [5]slop{{}, {}, evenSlop(3, 0), {}, evenSlop(2, 1)}; got != want {
		t.Errorf("under a pointer: %v, want %v", got, want)
	}
	underAFinger(t)
	ui.NewTester(view, 100, 100).Frame()
	if want := [5]slop{evenSlop(9, 9), evenSlop(1, 9), evenSlop(13, 7), {}, evenSlop(12, 11)}; got != want {
		t.Errorf("under a finger: %v, want %v", got, want)
	}
}

// What takes the press is larger than the key, the keys beside it stand where they stood, and a
// press in the slop is the key's own; one past it is not.
func TestASlopTakesThePressAndMovesNothing(t *testing.T) {
	k := InkOf("ink", false)
	m := slop{top: 9, right: 3, bottom: 9, left: 1}
	var pressed map[string]int
	row := func(c *ui.Context, key func()) {
		ui.Column(c).Size(300, 200).Padding(80).Children(func() {
			ui.Row(c).Height(30).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Box(c).Size(26, 26).Label("before")
				key()
				ui.Box(c).Size(26, 26).Label("after")
			})
		})
	}
	forms := map[string]func(c *ui.Context){
		"plain": func(c *ui.Context) {
			tapButton(ui.Box(c).Size(26, 26).Label("key"), k.Ink, 0, false, func() { pressed["plain"]++ })
		},
		"box": func(c *ui.Context) {
			tapButtonIn(slopBox(c, 26, 26, m).Label("key"), k.Ink, 0, m, false, func() { pressed["box"]++ }).Children(func() { slopFace(ui.Box(c).Size(26, 26)) })
		},
		"round": func(c *ui.Context) {
			tapButtonIn(slopRound(c, m).Label("key"), k.Ink, 0, m, false, func() { pressed["round"]++ }).Children(func() { slopFace(ui.Box(c).Size(26, 26)) })
		},
		"grown": func(c *ui.Context) {
			tapButtonIn(m.grow(ui.Box(c).Size(26+m.left+m.right, 26+m.top+m.bottom)).Label("key"), k.Ink, 0, m, false, func() { pressed["grown"]++ })
		},
	}
	stands := func(form string) (map[string]ui.Rect, *ui.Tester) {
		tt := ui.NewTester(func(c *ui.Context) { row(c, func() { forms[form](c) }) }, 300, 200)
		tt.Frame()
		return keysOf(t, tt, "before", "key", "after"), tt
	}
	plain, _ := stands("plain")
	for _, form := range []string{"box", "round", "grown"} {
		pressed = map[string]int{}
		got, tt := stands(form)
		if got["before"] != plain["before"] || got["after"] != plain["after"] {
			t.Errorf("%s: its neighbours stand at %v and %v, beside the plain key at %v and %v", form, got["before"], got["after"], plain["before"], plain["after"])
		}
		key := plain["key"]
		want := ui.Rect{X: key.X - m.left, Y: key.Y - m.top, W: key.W + m.left + m.right, H: key.H + m.top + m.bottom}
		if got["key"] != want {
			t.Errorf("%s: it takes its press in %v, want %v round the key at %v", form, got["key"], want, key)
		}
		if in := m.key(got["key"]); in != key {
			t.Errorf("%s: its veil stands at %v, the key at %v", form, in, key)
		}
		// In the slop over the key, in the slop on its right, then past the slop: no press.
		tt.ClickAt(key.X+key.W/2, key.Y-m.top+1)
		tt.Frame()
		tt.ClickAt(key.X+key.W+m.right-1, key.Y+key.H/2)
		tt.Frame()
		if pressed[form] != 2 {
			t.Errorf("%s: %d of 2 presses in its slop were its own", form, pressed[form])
		}
		tt.ClickAt(key.X+key.W/2, key.Y-m.top-2)
		tt.Frame()
		if pressed[form] != 2 {
			t.Errorf("%s: a press past its slop was taken", form)
		}
	}
}

// pressAt is where the last thing on the screen whose name begins with prefix takes its press.
func pressAt(t *testing.T, tt *ui.Tester, prefix string) ui.Rect {
	t.Helper()
	var at ui.Rect
	found := false
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, prefix) && !n.Offscreen {
			at, found = n.Bounds, true
		}
	}
	if !found {
		t.Fatalf("nothing named %q…: %q", prefix, tt.Texts())
	}
	return at
}

// aFingerFits is whether a press area holds a finger: 44 one way, and no less than 28 the other.
func aFingerFits(r ui.Rect) bool { return max(r.W, r.H) >= fingerFloor && min(r.W, r.H) >= 28 }

// Under a finger the small keys of a phone's page take their press in a finger's size, on
// every way in: the bar's, the capsule's two halves, an artifact's head keys and the sheet
// that asks before a removal. A press at the edge of that area is the key's own.
func TestSmallKeysTakeAFingerOnEverySource(t *testing.T) {
	asShipped(t)
	underAFinger(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		setFaceLook(mobileInk(InkOf("ink", false), 390))
		sw.settle()
		for _, name := range []string{"Search the board", "Agents, ", "Artifacts, "} {
			if r := pressAt(t, tt, name); !aFingerFits(r) {
				t.Errorf("%q takes its press in %v×%v", name, r.W, r.H)
			}
		}
		// The top edge of the artifacts' half is over the icon's round: the press is the icon's.
		arts := pressAt(t, tt, "Artifacts, ")
		tt.ClickAt(arts.X+arts.W/2, arts.Y+1)
		sw.settle()
		if s.p6.pending != "artifacts" {
			t.Fatalf("a press at the top of the artifacts' half opened %q", s.p6.pending)
		}
		s.p6.pending = ""
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		sw.settle()
		s.openItem("rr-note")
		sw.settle()
		for _, name := range []string{"Back to " + a.Name, "Pin release-checklist", "Full screen", "Remove release-checklist"} {
			if r := pressAt(t, tt, name); !aFingerFits(r) {
				t.Errorf("%q takes its press in %v×%v", name, r.W, r.H)
			}
		}
		// Under the × of the head, past its round: still the ×.
		del := pressAt(t, tt, "Remove release-checklist")
		tt.ClickAt(del.X+del.W/2, del.Y+del.H-1)
		sw.settle()
		if s.closing != "rr-note" {
			t.Fatalf("a press under the head's × asked to remove %q", s.closing)
		}
		cancel := pressAt(t, tt, "Cancel")
		if !aFingerFits(cancel) {
			t.Errorf("Cancel takes its press in %v×%v", cancel.W, cancel.H)
		}
		tt.ClickAt(cancel.X+cancel.W/2, cancel.Y+1)
		sw.settle()
		if s.closing != "" {
			t.Fatalf("a press over Cancel left the sheet asking about %q", s.closing)
		}
	})
}

// Under a pointer nothing that takes a press on an agent's page is under 24 points either way
// (WCAG 2.2's least), on every way in: the rail's +, the pager's arrows, the model's line.
func TestSmallKeysTakeAPointerOnEverySource(t *testing.T) {
	asShipped(t)
	onEverySource(t, firstWindowW, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		sw.settle()
		for _, name := range []string{"New agent", "New artifact", "Next", "Model and effort: "} {
			if r := pressAt(t, tt, name); min(r.W, r.H) < pointerFloor {
				t.Errorf("%q takes its press in %v×%v", name, r.W, r.H)
			}
		}
		// Beside the + of the bench's head, past its round: still the +.
		plus := pressAt(t, tt, "New agent")
		tt.ClickAt(plus.X+1, plus.Y+plus.H/2)
		sw.settle()
		if s.chatNew != "bench" {
			t.Fatalf("a press beside the bench's + opened %q", s.chatNew)
		}
	})
}
