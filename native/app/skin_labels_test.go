package app

import "testing"

// A label under Porcelain Deck and Pixel Bloom is the skin's text face, sentence case,
// untracked (skin_labels.go); under every other skin it is the mono capitals it was.
func TestSkinLabels(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"ARTIFACTS", "Artifacts"},
		{"RELEASE ROOM", "Release room"},
		{"4 AGENTS", "4 agents"},
		{"⇄ ROUTING", "⇄ Routing"},
		{"PAIR A PHONE", "Pair a phone"},
		{"MODELS & ACCOUNTS", "Models & accounts"},
		{"OPEN THE API", "Open the API"},
		{"YOUR MAC", "Your Mac"},
		{"Release Room", "Release Room"},
		{"working", "working"},
		{"Y", "Y"},
		{"", ""},
	} {
		if got := sentenceCase(c.in); got != c.want {
			t.Errorf("sentenceCase(%q) = %q, want %q", c.in, got, c.want)
		}
	}

	for _, id := range []string{"porcelain", "bloom"} {
		k := InkOf(id, false)
		if k.mono() == Mono || k.caps("working") != "working" || k.caps("WORKING") != "Working" || k.track(1.4) != 0 {
			t.Errorf("%s: face %q, caps %q/%q, tracking %v", id, k.mono(), k.caps("working"), k.caps("WORKING"), k.track(1.4))
		}
	}
	for _, id := range []string{"ink", "glass", "poi", "riso", "root"} {
		k := InkOf(id, false)
		if k.mono() != Mono || k.caps("working") != "WORKING" || k.track(1.4) != 1.4 {
			t.Errorf("%s changed: face %q, caps %q, tracking %v", id, k.mono(), k.caps("working"), k.track(1.4))
		}
	}

	// The selected per-row pick: a porcelain well with ink, never the black slab.
	k := InkOf("porcelain", false)
	if bg, fg := k.pickLit(); bg != k.Paper2 || fg != k.Ink {
		t.Errorf("porcelain pick %v on %v, want ink in the well", fg, bg)
	}
	ink := InkOf("ink", false)
	if bg, fg := ink.pickLit(); bg != ink.Ink || fg != ink.Paper {
		t.Errorf("ink's pick changed: %v on %v", fg, bg)
	}
}
