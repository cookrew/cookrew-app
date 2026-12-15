package app

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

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

// A label asks the ink for its face (k.mono()); only code is set in Mono itself. A new
// Font(Mono) outside the code's own files and lines fails here: under Porcelain Deck and
// Pixel Bloom it would be the one mono-caps label on a sans page.
func TestLabelsAskTheInkForTheirFace(t *testing.T) {
	codeFiles := regexp.MustCompile(`^(markdown|md_view|note_md|p2_term_ground|p6_stage_term|term[a-z_]*|p8_term_keys|p5_pair_code|p1_qr_code|p2_log|p3_keyboard|skin_[a-z]*|fonts_stacks[a-z_]*|paint)\.go$`)
	// Code outside those files: a tool call's name and arguments, a failed command's last
	// lines, the wall's keys (a <kbd>).
	codeLines := []string{"st.Call.Tool", "st.Call.Args", "f.LastLines", "kbd := func"}
	mono := regexp.MustCompile(`Font\(Mono\)|Font: *Mono\b|, Mono,`)
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || codeFiles.MatchString(f) {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(string(src), "\n")
		for i, line := range lines {
			if !mono.MatchString(line) {
				continue
			}
			ctx := line
			if i > 0 {
				ctx = lines[i-1] + line
			}
			if slices.ContainsFunc(codeLines, func(s string) bool { return strings.Contains(ctx, s) }) {
				continue
			}
			t.Errorf("%s:%d: a label set in Mono (use k.mono(), and k.caps/k.track): %s", f, i+1, strings.TrimSpace(line))
		}
	}
}
