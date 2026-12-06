package app

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// Theme QA 12-06 (rounds 1 and 2): chrome drew fixed radii, soft drop shadows
// and untinted icons under POI, file by file. Every view file is scanned now:
// a corner goes through k.R (painters through k.RF), a drop shadow's colour
// through k.shadow, an icon through k.Glyph. Artwork that is round in every
// theme (harness logos, avatar art, a pointer over a web page) says so on its
// line with `// round: <why>`; the Co mark is the brand's own drawing.
// skin_glass.go and skin_vi.go draw the themes themselves and are not scanned.
var unthemedSkip = map[string]bool{"skin_glass.go": true, "skin_vi.go": true}

func callArgs(line string, at int) (string, bool) {
	depth := 0
	for i := at; i < len(line); i++ {
		switch line[i] {
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				return line[at+1 : i], true
			}
		}
	}
	return "", false
}

func topArgs(s string) []string {
	var out []string
	depth, from := 0, 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '(', '[':
			depth++
		case ')', ']':
			depth--
		case ',':
			if depth == 0 {
				out = append(out, strings.TrimSpace(s[from:i]))
				from = i + 1
			}
		}
	}
	return append(out, strings.TrimSpace(s[from:]))
}

var (
	themedRadius = regexp.MustCompile(`^(\w+\.R\(|0$)`)
	shadowCall   = regexp.MustCompile(`(^|[^\w])Shadow\(`)
	painterFill  = regexp.MustCompile(`\bp\.(Fill|Stroke)\(`)
	numeric      = regexp.MustCompile(`^[0-9.]+$`)
	plainIcon    = regexp.MustCompile(`ui\.Icon\(c, IconOf\("([\w-]+)"\)\)`)
)

// unthemedChrome lists every line in src that draws chrome the worn theme cannot reach.
func unthemedChrome(src string) []string {
	var bad []string
	for i, line := range strings.Split(src, "\n") {
		code := strings.TrimSpace(line)
		if strings.HasPrefix(code, "//") || strings.Contains(line, "// round:") {
			continue
		}
		at := func(why string) { bad = append(bad, fmt.Sprintf("%d: %s: %s", i+1, why, code)) }
		for j := strings.Index(line, ".Radius("); j >= 0; {
			args, ok := callArgs(line, j+len(".Radius"))
			if ok {
				for _, a := range topArgs(args) {
					if a != "" && !themedRadius.MatchString(a) {
						at("a corner the theme cannot square (k.R)")
						break
					}
				}
			}
			next := strings.Index(line[j+1:], ".Radius(")
			if next < 0 {
				break
			}
			j += 1 + next
		}
		for _, m := range shadowCall.FindAllStringIndex(line, -1) {
			args, ok := callArgs(line, m[1]-1)
			if !ok {
				continue
			}
			if a := topArgs(args); len(a) == 5 && !strings.HasPrefix(a[4], "k.shadow(") {
				at("a drop shadow the theme cannot drop (k.shadow)")
			}
		}
		for _, m := range painterFill.FindAllStringIndex(line, -1) {
			args, ok := callArgs(line, m[1]-1)
			if !ok {
				continue
			}
			a := topArgs(args)
			if len(a) < 3 {
				continue
			}
			r := a[2]
			if r != "0" && numeric.MatchString(r) {
				at("a painted corner the theme cannot square (k.RF)")
			}
		}
		for _, m := range plainIcon.FindAllStringSubmatch(line, -1) {
			if m[1] != "mark" {
				at("an icon outside the theme's hand (k.Glyph)")
			}
		}
	}
	return bad
}

func TestNoChromeEscapesTheTheme(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || unthemedSkip[f] {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range unthemedChrome(string(src)) {
			t.Errorf("%s:%s", f, b)
		}
	}
}

// The scanner itself: each pattern QA found is caught, and the themed forms pass.
func TestUnthemedChromeScannerCatchesEachForm(t *testing.T) {
	for _, line := range []string{
		"\tui.Box(c).Radius(999)",
		"\tui.Box(c).Radius(d / 2)",
		"\tui.Box(c).Radius(L(6), L(6), 0, 0)",
		"\t\tShadow(0, 1, 2, 0, k.ShadowSm).", // a continuation line: round 1 missed this one
		"\te.Shadow(0, 10, 28, 0, k.Shadow)",
		"\tp.Fill(d, k.Ink, 4)",
		"\tui.Icon(c, IconOf(\"grid\")).Size(12, 12)",
	} {
		if len(unthemedChrome(line)) == 0 {
			t.Errorf("not caught: %s", line)
		}
	}
	for _, line := range []string{
		"\tui.Box(c).Radius(k.R(999))",
		"\tui.Box(c).Radius(k.R(L(6)), k.R(L(6)), 0, 0)",
		"\t\tShadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).",
		"\tp.Fill(d, k.Ink, k.RF(4))",
		"\tk.Glyph(c, \"grid\", fg, 12)",
		"\tui.Icon(c, IconOf(\"mark\")).Size(20, 25)",
		"\tui.Box(c).Radius(size / 2) // round: avatar artwork",
	} {
		if b := unthemedChrome(line); len(b) != 0 {
			t.Errorf("themed form flagged: %v", b)
		}
	}
}

func TestFlatThemeDropsShadowsAndPaperKeepsThem(t *testing.T) {
	if !InkOf("poi", false).flat() || !InkOf("poi", true).flat() {
		t.Fatal("POI is flat by day and at night")
	}
	if InkOf("ink", false).flat() || InkOf("ink", true).flat() {
		t.Fatal("Paper keeps its lifts")
	}
}

// Paper's primary fill keeps its ink: at night ink is light and on-gold dark,
// so swapping them repainted Paper's buttons and the send glyph.
func TestPaperPrimaryInkIsUnchanged(t *testing.T) {
	for _, night := range []bool{false, true} {
		if k := InkOf("ink", night); k.primaryInk() != k.Ink {
			t.Errorf("Paper night=%v: primary ink %v, want %v", night, k.primaryInk(), k.Ink)
		}
		if k := InkOf("poi", night); k.primaryInk() != k.OnGold {
			t.Errorf("POI night=%v: primary ink %v, want on-gold %v", night, k.primaryInk(), k.OnGold)
		}
	}
}

// A view draws its icons in its own theme, whatever another view drew before.
func TestGlyphCacheKeepsPaperSeparateFromPOI(t *testing.T) {
	paper, poi := InkOf("ink", false), InkOf("poi", false)
	colour := paper.Ink
	before := paper.glyphSVG("send", colour)
	if themed := poi.glyphSVG("send", colour); themed == before {
		t.Fatal("POI drew the Paper glyph")
	}
	if after := paper.glyphSVG("send", colour); after != before {
		t.Fatal("Paper did not get its own glyph after POI was drawn")
	}
}
