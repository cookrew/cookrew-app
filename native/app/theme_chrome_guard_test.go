package app

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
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
	themedRadius = regexp.MustCompile(`^(\w+\.(R|FaceR)\(|0$)`)
	shadowCall   = regexp.MustCompile(`(^|[^\w])Shadow\(`)
	radiusCall   = regexp.MustCompile(`(^|[^\w])Radius\(`)
	plainCrGlyph = regexp.MustCompile(`(^|[^\w.])CrGlyph\(c, `)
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
		// A chain wrapped onto its own line starts with Radius( itself: matched too.
		for _, m := range radiusCall.FindAllStringIndex(line, -1) {
			args, ok := callArgs(line, m[1]-1)
			if !ok {
				continue
			}
			for _, a := range topArgs(args) {
				if a != "" && !themedRadius.MatchString(a) {
					at("a corner the theme cannot square (k.R)")
					break
				}
			}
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
		if plainCrGlyph.MatchString(line) {
			at("an icon outside the theme's hand (k.CrGlyph)")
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
		"\t\tRadius(999).Background(k.Paper2).Border(1.5, k.Hair2).ZIndex(45).", // a chain wrapped onto its own line: round 2 missed these
		"\t\tRadius(12).Border(1, k.Hair2).Background(k.Card).",
		"\tCrGlyph(c, icon, k.Ink, 13)",
	} {
		if len(unthemedChrome(line)) == 0 {
			t.Errorf("not caught: %s", line)
		}
	}
	for _, line := range []string{
		"\tui.Box(c).Radius(k.R(999))",
		"\tui.Box(c).Radius(k.FaceR(d / 2))", // a face's own circle: square on POI, round on Glass
		"\tui.Box(c).Radius(k.R(L(6)), k.R(L(6)), 0, 0)",
		"\t\tShadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).",
		"\tp.Fill(d, k.Ink, k.RF(4))",
		"\tk.Glyph(c, \"grid\", fg, 12)",
		"\tui.Icon(c, IconOf(\"mark\")).Size(20, 25)",
		"\tui.Box(c).Radius(size / 2) // round: avatar artwork",
		"\t\tRadius(k.R(999)).Background(k.Paper2).",
		"\tk.CrGlyph(c, icon, k.Ink, 13)",
		"\tfunc (k Ink) R(v float32) float32 {",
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

// Theme QA round 3: at night the dark strip's band was k.Ink, light at night,
// and the more menu's lit row put light ink on the gold. A strip is dark and
// its words read on it, in both schemes; ink on a gold fill reads on it.
func TestStripAndLitRowsReadInBothSchemes(t *testing.T) {
	for _, id := range []string{"poi", "glass"} {
		for _, night := range []bool{false, true} {
			k := InkOf(id, night)
			if l := luminance(k.stripBG()); l > 0.1 {
				t.Errorf("%s night=%v: the status strip is light (%.2f)", id, night, l)
			}
			if r := contrastOf(k.stripInk(), k.stripBG()); r < 4.5 {
				t.Errorf("%s night=%v: strip words %.2f:1 on the strip", id, night, r)
			}
			if r := contrastOf(k.primaryInk(), k.Gold); r < 4.5 {
				t.Errorf("%s night=%v: ink on a lit (gold) row %.2f:1", id, night, r)
			}
		}
	}
}

func luminance(c ui.Color) float64 { return skinLuminance(fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B)) }

func contrastOf(a, b ui.Color) float64 {
	return skinContrast(fmt.Sprintf("#%02x%02x%02x", a.R, a.G, a.B), fmt.Sprintf("#%02x%02x%02x", b.R, b.G, b.B))
}

// THE CHAT BODY WEARS THE THEME FACE (Theme QA, 0.7.15): the log look's prompts,
// steps and replies, and a room's lines in it, set their words in the serif
// whatever the skin. The renderer sets them in --fv-serif (the skin's display
// face: Glass's mono, POI's Plex Sans); here that is k.face(), which keeps the
// serif for a skin without a VI (Paper). No bare Serif in those places, and none
// inside markdownIn, whose paragraphs and headings take the face they are given.
var bareSerif = regexp.MustCompile(`(^|[^\w.])Serif\b`)

func TestChatBodyWearsTheThemeFace(t *testing.T) {
	scan := func(file, from, to string) {
		t.Helper()
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		src := string(b)
		if from != "" {
			at := strings.Index(src, from)
			if at < 0 {
				t.Fatalf("%s: no %q", file, from)
			}
			src = src[at:]
			if end := strings.Index(src[len(from):], to); end >= 0 {
				src = src[:len(from)+end]
			}
		}
		for i, line := range strings.Split(src, "\n") {
			code, _, _ := strings.Cut(line, "//")
			if bareSerif.MatchString(code) {
				t.Errorf("%s: the chat body is set in a hard-coded serif (use k.face()): %s", file, strings.TrimSpace(line))
				_ = i
			}
		}
	}
	scan("p2_log.go", "", "")
	scan("p4_room_lines.go", "func (s *Store) p4TranscriptRoomLines", "\n}\n")
	scan("md_view.go", "func markdownIn(", "\n}\n")
	for id, want := range map[string]string{"glass": faceMono, "poi": poiFace, "ink": Serif} {
		if got := InkOf(id, true).face(); got != want {
			t.Errorf("%s: the chat body would be %q, want %q", id, got, want)
		}
	}
}
