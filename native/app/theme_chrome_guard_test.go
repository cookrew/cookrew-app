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
	// A corner goes through k.R, a face's circle through k.FaceR, or a skin's own corner
	// helper (skin_bloom.go · k.sheetRadius, k.bubbleCorners; skin_porcelain.go · k.replyCorners,
	// k.dockRadius, k.pickRadius), which reads the theme itself.
	themedRadius = regexp.MustCompile(`^(\w+\.(R|FaceR|sheetRadius|bubbleCorners|replyCorners|dockRadius|pickRadius)\(|0$)`)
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
		"\tui.Box(c).Radius(k.sheetRadius())",   // a skin's own corner (skin_bloom.go)
		"\tui.Box(c).Radius(k.bubbleCorners())", // a skin's own bubble corners
		"\tui.Box(c).Radius(k.FaceR(d / 2))",    // a face's own circle: square on POI, round on Glass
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
//
// Test Line, rc 372f6cbd4: the CHAT look was missed. Its replies went through
// Markdown(), which still passed the serif, and its prompt bubbles were a bare
// Sans, so Glass's bubble was not its mono. Markdown() is the chat's entry now
// (k.face(), list items k.bodyFace()); an artifact's page keeps the serif through
// SerifMarkdown. So chat.go and the room's lines are scanned whole for a bare
// Serif, Markdown() itself too, and every chat bubble's words for a bare Sans.
var (
	bareSerif     = regexp.MustCompile(`(^|[^\w.])Serif\b`)
	bareSans      = regexp.MustCompile(`(^|[^\w.])Sans\b`)
	serifMarkdown = regexp.MustCompile(`\b(SerifMarkdown|NoteMarkdown|SerifNoteMarkdown)\(`)
)

// chatSource is file, or only the part of it from `from` to the first `to` after it.
func chatSource(t *testing.T, file, from, to string) string {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	if from == "" {
		return src
	}
	at := strings.Index(src, from)
	if at < 0 {
		t.Fatalf("%s: no %q", file, from)
	}
	src = src[at:]
	if end := strings.Index(src[len(from):], to); end >= 0 {
		src = src[:len(from)+end]
	}
	return src
}

// facedLines is src's lines whose code (a // comment cut off) re matches.
func facedLines(src string, re *regexp.Regexp) []string {
	var out []string
	for _, line := range strings.Split(src, "\n") {
		if code, _, _ := strings.Cut(line, "//"); re.MatchString(code) {
			out = append(out, strings.TrimSpace(line))
		}
	}
	return out
}

func TestChatBodyWearsTheThemeFace(t *testing.T) {
	type place struct{ file, from string }
	scan := func(re *regexp.Regexp, why string, places ...place) {
		t.Helper()
		for _, p := range places {
			for _, line := range facedLines(chatSource(t, p.file, p.from, "\n}\n"), re) {
				t.Errorf("%s: %s: %s", p.file, why, line)
			}
		}
	}
	scan(bareSerif, "the chat body is set in a hard-coded serif (use k.face())",
		place{"p2_log.go", ""}, place{"chat.go", ""}, place{"p4_room_lines.go", ""},
		place{"md_view.go", "func Markdown("}, place{"md_view.go", "func markdownIn("})
	scan(bareSans, "a chat bubble's words are set in a hard-coded sans (use k.bodyFace())",
		place{"chat.go", "func (s *Store) chatTurnRoom("}, place{"md_view.go", "func Markdown("},
		place{"p4_room_lines.go", "func (s *Store) p4RoomLines("},
		place{"p4_room_lines.go", "func p4RoomPrompt("}, place{"p4_room_lines.go", "func p4RoomWords("})
	scan(serifMarkdown, "the chat draws its words through Markdown, not a page's serif entry",
		place{"p2_log.go", ""}, place{"chat.go", ""}, place{"p4_room_lines.go", ""})
	for id, want := range map[string][2]string{
		"glass": {faceMono, faceMono}, "poi": {poiFace, poiFace}, "ink": {Serif, Sans},
	} {
		k := InkOf(id, true)
		if got := k.face(); got != want[0] {
			t.Errorf("%s: a chat reply would be %q, want %q", id, got, want[0])
		}
		if got := k.bodyFace(); got != want[1] {
			t.Errorf("%s: a chat bubble would be %q, want %q", id, got, want[1])
		}
	}
}

// THE NOTE BODY WEARS THE THEME FACE TOO (0.7.15, after e8f0e6106): a note's full
// view is .zv-fullview .note-body, set in --fv-serif, which a skin's look turns
// into its display face (skin-look.ts: --font-serif → --sumi-serif → --fv-serif).
// NoteMarkdown passed a bare Serif to its spans, so a note on Glass or POI read in
// Iowan while its name, its markers and the web's note read in the skin's face.
// NoteMarkdown is the full view's entry now (k.face()); an artifact's white page,
// an iframe outside the skin, keeps the serif through SerifNoteMarkdown.
var serifNote = regexp.MustCompile(`\bSerifNoteMarkdown\(`)

func TestNoteBodyWearsTheThemeFace(t *testing.T) {
	for _, p := range []string{"func NoteMarkdown(", "func noteMarkdownIn(", "func noteSpans("} {
		for _, line := range facedLines(chatSource(t, "note_md.go", p, "\n}\n"), bareSerif) {
			t.Errorf("note_md.go: a note's body is set in a hard-coded serif (use k.face()): %s", line)
		}
	}
	for _, line := range facedLines(chatSource(t, "item.go", "", ""), serifNote) {
		t.Errorf("item.go: a note's full view draws through the page's serif entry: %s", line)
	}
	if len(facedLines(chatSource(t, "artifact_sheet.go", "", ""), serifNote)) == 0 {
		t.Errorf("artifact_sheet.go: a note on an artifact's white page should keep the serif (SerifNoteMarkdown)")
	}
	// A note's words take the face; its inline code keeps Mono at the code size.
	for id, want := range map[string]string{"glass": faceMono, "poi": poiFace, "ink": Serif} {
		k := InkOf(id, true)
		spans := noteSpans(k, []MdInline{{Type: "text", Value: "a"}, {Type: "code", Value: "b"}}, k.face(), noteSize, 400)
		if spans[0].Font != want || spans[0].Size != noteSize {
			t.Errorf("%s: a note's words are %q at %v, want %q at %v", id, spans[0].Font, spans[0].Size, want, noteSize)
		}
		if spans[1].Font != Mono || spans[1].Size == noteSize {
			t.Errorf("%s: a note's inline code is %q at %v, want Mono at the code size", id, spans[1].Font, spans[1].Size)
		}
	}
}

// The scanners catch the lines that shipped in rc 372f6cbd4, and pass their fixes.
func TestChatFaceScannersCatchTheShippedLines(t *testing.T) {
	for _, c := range []struct {
		re   *regexp.Regexp
		line string
		hit  bool
	}{
		{bareSerif, `markdownIn(c, k, src, w, Serif, Sans, mdLine, false)`, true},
		{bareSans, `markdownIn(c, k, src, w, Serif, Sans, mdLine, false)`, true},
		{bareSans, `t := ui.Text(c, words).Font(Sans).FontSize(13.5).LineHeight(1.45)`, true},
		{serifMarkdown, `SerifMarkdown(c, k, fold.Answer, bubbleMax-24)`, true},
		{bareSerif, `markdownIn(c, k, src, w, k.face(), k.bodyFace(), mdLine, false)`, false},
		{bareSans, `t := ui.Text(c, words).Font(k.bodyFace()).FontSize(13.5)`, false},
		{bareSerif, `Face: faceSerif, // set in Serif before`, false},
		{serifMarkdown, `Markdown(c, k, fold.Answer, bubbleMax-24)`, false},
		// and the note body's line that shipped in e8f0e6106
		{bareSerif, `spans := mdSpans(k, nodes, Serif, weight, false, k.Ink)`, true},
		{bareSerif, `spans := mdSpans(k, nodes, face, weight, false, k.Ink)`, false},
		{serifNote, `page(func(inner float32) { SerifNoteMarkdown(c, k, p.Markdown, inner) })`, true},
		{serifNote, `NoteMarkdown(c, k, content, w-28)`, false},
	} {
		if got := len(facedLines(c.line, c.re)) > 0; got != c.hit {
			t.Errorf("%s on %q: caught %v, want %v", c.re, c.line, got, c.hit)
		}
	}
}

// THE SERIF IS SWEPT, NOT CHASED (Theme QA, 0.7.15, round 4): three rounds fixed a
// hard-coded serif one view at a time (the log, the chat, the note) and each round
// left others: the remote pick's question, the Selected sandbox notice, the board's
// site titles, the console's New device sheet, the phone's ‹, and the console pair
// page, which counted its lines in the serif while it drew them in Glass's wider
// mono, so its boxes came out short. Now every non-test file under native/app is
// scanned: a bare Serif, or a font stack naming serif, Iowan or Georgia, is red
// unless its file:declaration is on this list, with the reason it keeps the serif.
var serifAllowed = map[string]string{
	"fonts_stacks.go:Serif":           "the app's serif itself",
	"fonts_stacks_windows.go:Serif":   "the app's serif itself, with Windows' fallbacks",
	"md_view.go:SerifMarkdown":        "an artifact's white page, an iframe outside the skin",
	"note_md.go:SerifNoteMarkdown":    "a note on an artifact's white page",
	"skin_vi.go:skinFaceOf":           "ink and root keep the serif",
	"skin_vi.go:face":                 "a skin without a VI falls back to the serif",
	"skin_faces.go:faceSerif":         "a skin's own display face",
	"skin_porcelain.go:facePorcelain": "Porcelain Deck's own display face (New York)",
	"skin_faces.go:faceSongti":        "a skin's own display face",
	"skin_looks.go:skinLooks":         "broadsheet's own display face",
	"skin_tokens.go:skinSwatchOf":     "the skin picker's swatch shows that skin's face",
	"new_device.go:newSheetSay":       "picks the serif's lift; a VI face takes the other branch",
	"p6_header_phone.go:p6BackFace":   "Paper's ‹ stays in Georgia, as measured against Chrome; a VI sets it in its face",
}

// goLine is one source line: its code with every literal blanked to "" and its
// comment cut, the literals' contents, and the declaration it is in.
type goLine struct {
	n          int
	code, decl string
	lits       []string
}

var (
	declFunc  = regexp.MustCompile(`^func (?:\([^)]*\) )?(\w+)`)
	declOne   = regexp.MustCompile(`^(?:var|const|type) (\w+)`)
	declBlock = regexp.MustCompile(`^(?:var|const) \($`)
	declEntry = regexp.MustCompile(`^\t(\w+)`)
)

// goLines splits src into lines, reading strings, runes and comments as Go does,
// a raw string or a block comment across lines included.
func goLines(src string) []goLine {
	var out []goLine
	var code, lit strings.Builder
	var lits []string
	state := byte(0) // 0 code; '"', '`', '\'' in a literal; '*' a block comment; '/' a line comment
	endLit := func() {
		lits, state = append(lits, lit.String()), 0
		lit.Reset()
	}
	flush := func() {
		if state == '`' { // a raw string goes on: its part on this line is a literal of the line
			lits = append(lits, lit.String())
			lit.Reset()
		}
		out = append(out, goLine{n: len(out) + 1, code: code.String(), lits: lits})
		code.Reset()
		lits = nil
	}
	for i := 0; i < len(src); i++ {
		ch := src[i]
		if ch == '\n' {
			if state == '"' || state == '\'' {
				endLit()
			}
			flush()
			if state == '/' {
				state = 0
			}
			continue
		}
		switch state {
		case 0:
			switch {
			case ch == '/' && i+1 < len(src) && src[i+1] == '/':
				state = '/'
			case ch == '/' && i+1 < len(src) && src[i+1] == '*':
				state, i = '*', i+1
			case ch == '"' || ch == '`' || ch == '\'':
				state = ch
				code.WriteString(`""`)
			default:
				code.WriteByte(ch)
			}
		case '"', '\'':
			switch {
			case ch == '\\' && i+1 < len(src) && src[i+1] != '\n':
				lit.WriteByte(ch)
				lit.WriteByte(src[i+1])
				i++
			case ch == state:
				endLit()
			default:
				lit.WriteByte(ch)
			}
		case '`':
			if ch == '`' {
				endLit()
			} else {
				lit.WriteByte(ch)
			}
		case '*':
			if ch == '*' && i+1 < len(src) && src[i+1] == '/' {
				state, i = 0, i+1
			}
		}
	}
	flush()
	decl, block := "", false
	for i, l := range out {
		switch {
		case declFunc.MatchString(l.code):
			decl, block = declFunc.FindStringSubmatch(l.code)[1], false
		case declBlock.MatchString(l.code):
			decl, block = "", true
		case declOne.MatchString(l.code):
			decl, block = declOne.FindStringSubmatch(l.code)[1], false
		case block && l.code == ")":
			block = false
		case block && declEntry.MatchString(l.code):
			decl = declEntry.FindStringSubmatch(l.code)[1]
		}
		out[i].decl = decl
	}
	return out
}

// serifStack: a literal is a font stack naming the serif (the generic serif,
// Iowan or Georgia as an entry), not a sentence that says the word.
func serifStack(lit string) bool {
	for _, item := range strings.Split(lit, ",") {
		item = strings.ToLower(strings.Trim(strings.TrimSpace(item), `'";`))
		if item == "serif" || item == "georgia" || strings.HasPrefix(item, "iowan") {
			return true
		}
	}
	return false
}

// serifUses is src's lines that set the serif: a bare Serif in their code (the
// chat guard's facedLines and bareSerif), or a serif font stack in a literal.
func serifUses(src string) []goLine {
	var out []goLine
	for _, l := range goLines(src) {
		hit := len(facedLines(l.code, bareSerif)) > 0
		for _, lit := range l.lits {
			hit = hit || serifStack(lit)
		}
		if hit {
			out = append(out, l)
		}
	}
	return out
}

func TestNoBareSerifOutsideAllowlist(t *testing.T) {
	used := map[string]bool{}
	err := filepath.WalkDir(".", func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path != "." && (d.Name() == "testdata" || strings.HasPrefix(d.Name(), ".")) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		lines := strings.Split(string(b), "\n")
		for _, l := range serifUses(string(b)) {
			key := filepath.ToSlash(path) + ":" + l.decl
			if _, ok := serifAllowed[key]; ok {
				used[key] = true
				continue
			}
			t.Errorf("%s:%d: set in the serif whatever the skin (use k.face(), or allow %q with its reason): %s",
				path, l.n, key, strings.TrimSpace(lines[l.n-1]))
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range serifAllowed {
		if !used[key] {
			t.Errorf("%s is allowed the serif but no longer sets it: take it off serifAllowed", key)
		}
	}
}

// The sweep's scanner: each form that shipped in 0.7.15 is caught in the declaration
// it stood in; the fixes, the skins' own names and prose about serifs pass.
func TestSerifSweepScannerCatchesTheShippedLines(t *testing.T) {
	for _, c := range []struct {
		src, decl string
		hit       bool
	}{
		{"func (s *Store) remotePick() {\n\tp4Lines(c, q, ui.Span{Font: Serif, Size: L(15)}, w, h, 1)\n}", "remotePick", true},
		{"func f() {\n\tspans[i].Font, spans[i].Size, spans[i].Color = Serif, 14, k.Ink\n}", "f", true},
		{"func p5PairLines(c *ui.Context, text string, size float32) float32 {\n\tw, _ := c.MeasureText(0, ui.Span{Text: text, Font: Serif, Size: size})\n}", "p5PairLines", true},
		{"func (s *Store) p6PhoneFullRoute() {\n\tui.Text(c, \"‹\").Font(\"Georgia, serif\").FontSize(20)\n}", "p6PhoneFullRoute", true},
		{"func f() {\n\tx := \"'Iowan Old Style', Palatino\"\n}", "f", true},
		{"const (\n\tSerif = \"Iowan Old Style, Georgia, serif\"\n\tMono  = \"JetBrains Mono\"\n)", "Serif", true},
		{"var skinLooks = map[string]skinLook{\n\t\"b\": {\n\t\tDisplay: \"Georgia, 'Times New Roman', serif\",\n\t},\n}", "skinLooks", true},
		{"func f() {\n\tx := `a\nfont-family: Georgia, serif;\nb`\n}", "f", true},
		{"func f() {\n\tp4Lines(c, q, ui.Span{Font: k.face(), Size: L(15)}, w, h, 1)\n}", "", false},
		{"func f() {\n\tSerifMarkdown(c, k, src, w) // the page keeps Serif\n}", "", false},
		{"func f() {\n\tDisplay: faceSerif, /* Serif */\n}", "", false},
		{"func f() {\n\tui.Text(c, x).Font(\"Arial, Helvetica, sans-serif\")\n}", "", false},
		{"var looks = []skinLook{\n\t{Note: \"Newsprint, serif headlines and vermilion\"},\n}", "", false},
		{"func f() {\n\tx := \"https://example.com/Serif\" + `Serif headlines`\n}", "", false},
		{"func f() {\n\tx, y := \"https://example.com\", Serif\n}", "f", true}, // a // in a string is no comment
		{"func f() {\n\tui.Text(c, x).Font(`Serif`)\n}", "f", true},            // the generic, in any case
	} {
		uses := serifUses(c.src)
		if got := len(uses) > 0; got != c.hit {
			t.Errorf("%q: caught %v, want %v", c.src, got, c.hit)
			continue
		}
		if c.hit && uses[0].decl != c.decl {
			t.Errorf("%q: caught in %q, want %q", c.src, uses[0].decl, c.decl)
		}
	}
}
