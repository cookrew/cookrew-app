package app

import "testing"

func TestLiveMouseKeepsTrackingFromTheTerminal(t *testing.T) {
	var m liveMouse
	got := m.Filter("\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1015hhello")
	if want := liveNoAltScroll + "\x1b[?1049h\x1b[?1006h\x1b[?1015hhello"; got != want {
		t.Fatalf("filtered %q, want %q", got, want)
	}
	if w := m.wheel(-2); w != "\x1b[<64;1;1M\x1b[<64;1;1M" {
		t.Fatalf("wheel up 2 sent %q", w)
	}
	if w := m.wheel(1); w != "\x1b[<65;1;1M" {
		t.Fatalf("wheel down 1 sent %q", w)
	}
	// Later chunks get no second 1007 reset.
	if got := m.Filter("more"); got != "more" {
		t.Fatalf("second chunk %q", got)
	}
}

func TestLiveMouseJoinedAndSplitModes(t *testing.T) {
	var m liveMouse
	m.Filter("")
	// Several modes in one sequence: only the tracking ones go.
	if got := m.Filter("\x1b[?25;1003;2004h"); got != "\x1b[?25;2004h" {
		t.Fatalf("joined modes: %q", got)
	}
	// A sequence cut between two chunks is held, then filtered whole.
	if got := m.Filter("text\x1b[?10"); got != "text" {
		t.Fatalf("first half: %q", got)
	}
	if got := m.Filter("02h after"); got != " after" {
		t.Fatalf("second half: %q", got)
	}
	// Alternate scroll never comes back on.
	if got := m.Filter("\x1b[?1007h\x1b[?1007l"); got != "\x1b[?1007l" {
		t.Fatalf("1007: %q", got)
	}
	// Other escapes pass, a colour cut after its CSI included.
	if got := m.Filter("\x1b[1;3"); got != "\x1b[1;3" {
		t.Fatalf("a CSI that is no private mode: %q", got)
	}
}

func TestLiveMouseWheelFollowsTheStream(t *testing.T) {
	var m liveMouse
	if w := m.wheel(-3); w != "" {
		t.Fatalf("no mouse asked, the wheel sent %q", w)
	}
	m.Filter("\x1b[?1000h") // no SGR: the legacy encoding
	if w := m.wheel(-1); w != "\x1b[M`!!" {
		t.Fatalf("legacy wheel up %q", w)
	}
	m.Filter("\x1b[?1000l")
	if w := m.wheel(-1); w != "" {
		t.Fatalf("mouse let go, the wheel sent %q", w)
	}
	m.Filter("\x1b[?1003h\x1b[?1006h")
	// A reset forgets what was asked and turns alternate scroll off again.
	if got := m.Filter("\x1bcok"); got != "\x1bc"+liveNoAltScroll+"ok" {
		t.Fatalf("reset: %q", got)
	}
	if w := m.wheel(-1); w != "" {
		t.Fatalf("after a reset the wheel sent %q", w)
	}
	// Modes asked before a reset in the same chunk are forgotten with it; those after it are not.
	m.Filter("\x1b[?1003h\x1bc")
	if w := m.wheel(-1); w != "" {
		t.Fatalf("a reset after 1003 in one chunk, the wheel sent %q", w)
	}
	m.Filter("\x1bc\x1b[?1000h\x1b[?1006h")
	if w := m.wheel(1); w != "\x1b[<65;1;1M" {
		t.Fatalf("1000 after a reset in one chunk, the wheel sent %q", w)
	}
}
