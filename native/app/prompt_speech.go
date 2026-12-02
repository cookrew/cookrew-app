package app

import (
	"math"
	"regexp"
	"strings"
)

// Spoken replies and dictation, in words (shared/speakable.ts,
// prompt/dictation.ts): a reply's markdown as the sentences a voice reads, in
// chunks that start small, and the words the ear heard put into a draft.
// JavaScript strings count UTF-16 units: so do these. Checked against the TS
// (prompt_oracle_test.go).

const (
	speakMax     = 1500
	chunkFirst   = 36
	chunkRest    = 240
	chunkRamp    = 2.5
	cjkStops     = "\u3002\uff01\uff1f\uff1b\u2026"
	speakStops   = ".!?;:," + cjkStops + "\uff1a\uff0c"
	glyphRunes   = "\u23fa\u23bf\u25cf\u2022\u2713\u2714\u2717\u2718"
	splitCommas  = ",\uff0c\u3001\uff1a:"
	jsSpaceClass = `[` + jsSpace + `]`
)

var cjkRE = regexp.MustCompile(`[\x{3400}-\x{9fff}\x{f900}-\x{faff}]`)

func hasCjk(text string) bool { return cjkRE.MatchString(text) }

// extendedPictographic is Unicode's Extended_Pictographic (emoji-data.txt), which RE2 lacks.
var extendedPictographic = [][2]rune{
	{0xA9, 0xA9}, {0xAE, 0xAE}, {0x203C, 0x203C}, {0x2049, 0x2049}, {0x2122, 0x2122}, {0x2139, 0x2139}, {0x2194, 0x2199},
	{0x21A9, 0x21AA}, {0x231A, 0x231B}, {0x2328, 0x2328}, {0x2388, 0x2388}, {0x23CF, 0x23CF}, {0x23E9, 0x23F3},
	{0x23F8, 0x23FA}, {0x24C2, 0x24C2}, {0x25AA, 0x25AB}, {0x25B6, 0x25B6}, {0x25C0, 0x25C0}, {0x25FB, 0x25FE},
	{0x2600, 0x2605}, {0x2607, 0x2612}, {0x2614, 0x2685}, {0x2690, 0x2705}, {0x2708, 0x2712}, {0x2714, 0x2714},
	{0x2716, 0x2716}, {0x271D, 0x271D}, {0x2721, 0x2721}, {0x2728, 0x2728}, {0x2733, 0x2734}, {0x2744, 0x2744},
	{0x2747, 0x2747}, {0x274C, 0x274C}, {0x274E, 0x274E}, {0x2753, 0x2755}, {0x2757, 0x2757}, {0x2763, 0x2767},
	{0x2795, 0x2797}, {0x27A1, 0x27A1}, {0x27B0, 0x27B0}, {0x27BF, 0x27BF}, {0x2934, 0x2935}, {0x2B05, 0x2B07},
	{0x2B1B, 0x2B1C}, {0x2B50, 0x2B50}, {0x2B55, 0x2B55}, {0x3030, 0x3030}, {0x303D, 0x303D}, {0x3297, 0x3297},
	{0x3299, 0x3299}, {0x1F000, 0x1F0FF}, {0x1F10D, 0x1F10F}, {0x1F12F, 0x1F12F}, {0x1F16C, 0x1F171}, {0x1F17E, 0x1F17F},
	{0x1F18E, 0x1F18E}, {0x1F191, 0x1F19A}, {0x1F1AD, 0x1F1E5}, {0x1F201, 0x1F20F}, {0x1F21A, 0x1F21A}, {0x1F22F, 0x1F22F},
	{0x1F232, 0x1F23A}, {0x1F23C, 0x1F23F}, {0x1F249, 0x1F3FA}, {0x1F400, 0x1F53D}, {0x1F546, 0x1F64F}, {0x1F680, 0x1F6FF},
	{0x1F774, 0x1F77F}, {0x1F7D5, 0x1F7FF}, {0x1F80C, 0x1F80F}, {0x1F848, 0x1F84F}, {0x1F85A, 0x1F85F}, {0x1F888, 0x1F88F},
	{0x1F8AE, 0x1F8FF}, {0x1F90C, 0x1F93A}, {0x1F93C, 0x1F945}, {0x1F947, 0x1FAFF}, {0x1FC00, 0x1FFFD},
}

func isPictograph(r rune) bool {
	for _, rg := range extendedPictographic {
		if r >= rg[0] && r <= rg[1] {
			return true
		}
	}
	return false
}

// withoutGlyphs drops box drawing, the TUIs' bullets and ticks, and pictographs (with their emoji selector).
func withoutGlyphs(s string) string {
	rs := []rune(s)
	var b strings.Builder
	for i := 0; i < len(rs); i++ {
		r := rs[i]
		if (r >= 0x2500 && r <= 0x259f) || strings.ContainsRune(glyphRunes, r) {
			continue
		}
		if isPictograph(r) {
			if i+1 < len(rs) && rs[i+1] == 0xfe0f {
				i++
			}
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

var (
	mdImage        = regexp.MustCompile(`!\[([^\]]*)\]\([^)]*\)`)
	mdLink         = regexp.MustCompile(`\[([^\]]+)\]\([^)]*\)`)
	speakURL       = regexp.MustCompile(`https?://(?:www\.)?([^/` + jsSpace + `)?#:]+)[^` + jsSpace + `)]*`)
	mdCode         = regexp.MustCompile("`([^`]*)`")
	mdBold         = regexp.MustCompile(`\*\*([^*]+)\*\*`)
	mdBold2        = regexp.MustCompile(`__([^_]+)__`)
	mdItalic       = regexp.MustCompile(`\*([^*` + jsSpace + `][^*]*)\*`)
	mdStrike       = regexp.MustCompile(`~~([^~]+)~~`)
	htmlTag        = regexp.MustCompile(`</?[a-zA-Z][^>]*>`)
	rootedPath     = regexp.MustCompile(`(?:~|\.{1,2})?(?:/[\w.@+-]+){2,}(?::\d+){0,2}`)
	wordPath       = regexp.MustCompile(`\b[\w.-]+(?:/[\w.@+-]+){2,}(?::\d+){0,2}`)
	linePorts      = regexp.MustCompile(`(?::\d+)+$`)
	ruleLine       = regexp.MustCompile(`^(?:-{3,}|\*{3,}|_{3,})$`)
	tableLine      = regexp.MustCompile(`^\|` + jsDot + `*\|$`)
	speakTableRule = regexp.MustCompile(`^\|[` + jsSpace + `:|-]+\|$`)
	headingMd      = regexp.MustCompile(`^#{1,6}` + jsSpaceClass + `+`)
	listedMd       = regexp.MustCompile(`^(?:[-*+]|\d+[.)])` + jsSpaceClass + `+`)
	quotedMd       = regexp.MustCompile(`^(?:>` + jsSpaceClass + `?)+`)
)

func lastSegment(path string) string {
	p := strings.Split(linePorts.ReplaceAllString(path, ""), "/")
	return p[len(p)-1]
}

func inlineWords(line string) string {
	line = mdImage.ReplaceAllString(line, "$1")
	line = mdLink.ReplaceAllString(line, "$1")
	line = speakURL.ReplaceAllString(line, "$1")
	line = mdCode.ReplaceAllString(line, "$1")
	line = mdBold.ReplaceAllString(line, "$1")
	line = mdBold2.ReplaceAllString(line, "$1")
	line = mdItalic.ReplaceAllString(line, "$1")
	line = mdStrike.ReplaceAllString(line, "$1")
	line = htmlTag.ReplaceAllString(line, "")
	line = rootedPath.ReplaceAllStringFunc(line, lastSegment)
	line = wordPath.ReplaceAllStringFunc(line, lastSegment)
	line = withoutGlyphs(line)
	return jsTrim(jsSpaces.ReplaceAllString(line, " "))
}

type speakUnit struct {
	text       string
	structural bool
}

func lineUnit(raw string) *speakUnit {
	line := jsTrim(raw)
	if ruleLine.MatchString(line) {
		return nil
	}
	if tableLine.MatchString(line) {
		if speakTableRule.MatchString(line) {
			return nil
		}
		u := u16Of(line)
		var cells []string
		for _, c := range strings.Split(u.slice(1, len(u)-1), "|") {
			if w := inlineWords(c); w != "" {
				cells = append(cells, w)
			}
		}
		if len(cells) == 0 {
			return nil
		}
		return &speakUnit{strings.Join(cells, ", "), true}
	}
	heading, listed := headingMd.MatchString(line), listedMd.MatchString(line)
	text := inlineWords(listedMd.ReplaceAllString(quotedMd.ReplaceAllString(headingMd.ReplaceAllString(line, ""), ""), ""))
	if text == "" {
		return nil
	}
	return &speakUnit{text, heading || listed}
}

func unitsOf(md string) []speakUnit {
	var units []speakUnit
	var para []string
	flush := func() {
		if len(para) > 0 {
			units = append(units, speakUnit{strings.Join(para, " "), false})
		}
		para = nil
	}
	for _, raw := range strings.Split(md, "\n") {
		if jsTrim(raw) == "" {
			flush()
			continue
		}
		u := lineUnit(raw)
		if u == nil {
			continue
		}
		if u.structural {
			flush()
			units = append(units, *u)
		} else {
			para = append(para, u.text)
		}
	}
	flush()
	return units
}

func lastUnit(s string) string {
	u := u16Of(s)
	return u.slice(len(u)-1, len(u))
}

func withStop(text string) string {
	if strings.Contains(speakStops, lastUnit(text)) {
		return text
	}
	if hasCjk(text) {
		return text + "\u3002"
	}
	return text + "."
}

func unitSpace(u uint16) bool { return isJSSpace(rune(u)) }

func lastSentenceEnd(u u16) int {
	for i := len(u) - 1; i >= 0; i-- {
		c := rune(u[i])
		if strings.ContainsRune(cjkStops, c) || c == '!' || c == '?' {
			return i
		}
		if c == '.' && (i+1 == len(u) || unitSpace(u[i+1])) {
			return i
		}
	}
	return -1
}

// withoutFences drops fenced code: ``` or ~~~ to the same fence, or to the end.
func withoutFences(s string) string {
	var b strings.Builder
	for {
		i, f := -1, ""
		for _, fence := range []string{"```", "~~~"} {
			if j := strings.Index(s, fence); j >= 0 && (i < 0 || j < i) {
				i, f = j, fence
			}
		}
		if i < 0 {
			b.WriteString(s)
			return b.String()
		}
		b.WriteString(s[:i])
		b.WriteString("\n")
		rest := s[i+3:]
		if j := strings.Index(rest, f); j >= 0 {
			s = rest[j+3:]
		} else {
			s = ""
		}
	}
}

// speakableText is a reply as a voice reads it: prose, no code, no markup, at most max units.
func speakableText(md string, maxLen int) string {
	prose := withoutFences(strings.ReplaceAll(strings.ReplaceAll(md, "\r\n", "\n"), "\r", "\n"))
	units := unitsOf(prose)
	parts := make([]string, len(units))
	for i, u := range units {
		if u.structural || i < len(units)-1 {
			parts[i] = withStop(u.text)
		} else {
			parts[i] = u.text
		}
	}
	text := strings.Join(parts, " ")
	u := u16Of(text)
	if len(u) <= maxLen {
		return text
	}
	cut := u[:maxLen]
	if end := lastSentenceEnd(cut); float64(end) > float64(maxLen)/2 {
		return jsTrim(cut.slice(0, end+1))
	}
	return jsTrim(cut.slice(0, len(cut)))
}

func sentencesOf(text string) []string {
	u := u16Of(text)
	var out []string
	start := 0
	for i := 0; i < len(u); i++ {
		c := rune(u[i])
		ends := strings.ContainsRune(cjkStops, c) || c == '!' || c == '?' || c == ';' || c == '\n' ||
			(c == '.' && (i+1 == len(u) || unitSpace(u[i+1])))
		if !ends {
			continue
		}
		if s := jsTrim(u.slice(start, i+1)); s != "" {
			out = append(out, s)
		}
		start = i + 1
	}
	if tail := jsTrim(u.slice(start, len(u))); tail != "" {
		out = append(out, tail)
	}
	return out
}

func lastIndex16(u u16, mark uint16) int {
	for i := len(u) - 1; i >= 0; i-- {
		if u[i] == mark {
			return i
		}
	}
	return -1
}

func splitOnce(piece string, limit int) (string, string) {
	u := u16Of(piece)
	window := u[:min(limit, len(u))]
	comma := -1
	for _, m := range splitCommas {
		comma = max(comma, lastIndex16(window, uint16(m)))
	}
	if comma > 0 {
		return jsTrim(u.slice(0, comma+1)), jsTrim(u.slice(comma+1, len(u)))
	}
	space := lastIndex16(u[:min(limit+1, len(u))], ' ')
	if float64(space) > float64(limit)/3 {
		return jsTrim(u.slice(0, space)), jsTrim(u.slice(space+1, len(u)))
	}
	return u.slice(0, limit), u.slice(limit, len(u))
}

func joiner(left, right string) string {
	last := lastUnit(left)
	if hasCjk(last) || strings.Contains(cjkStops, last) {
		r := u16Of(right)
		if hasCjk(r.slice(0, 1)) {
			return ""
		}
	}
	return " "
}

// speechChunks is the text in pieces a voice asks for one by one: a short first, then longer.
func speechChunks(text string) []string {
	out := []string{}
	current := ""
	limit := func() int {
		return int(math.Min(chunkRest, math.Floor(chunkFirst*math.Pow(chunkRamp, float64(len(out)))+0.5)))
	}
	var add func(piece string)
	add = func(piece string) {
		if piece == "" {
			return
		}
		joined := piece
		if current != "" {
			joined = current + joiner(current, piece) + piece
		}
		if u16len(joined) <= limit() {
			current = joined
			return
		}
		if current != "" {
			out = append(out, current)
		}
		current = ""
		if u16len(piece) <= limit() {
			current = piece
			return
		}
		head, tail := splitOnce(piece, limit())
		out = append(out, head)
		add(tail)
	}
	for _, s := range sentencesOf(text) {
		add(s)
	}
	if current != "" {
		out = append(out, current)
	}
	return out
}

// withHeard is the draft with the heard words after it.
func withHeard(draft, heard string) string {
	words := jsTrim(heard)
	if words == "" {
		return draft
	}
	if jsTrim(draft) != "" {
		return strings.TrimRightFunc(draft, isJSSpace) + " " + words
	}
	return words
}

// earSays is what the placeholder says while the ear is open ("" for nothing).
func earSays(ear, phase, heard string) string {
	if phase == "idle" {
		return ""
	}
	if ear == "phone" {
		if phase == "hearing" {
			return "● Recording… tap the mic to finish"
		}
		return "The Mac is listening…"
	}
	if phase == "hearing" {
		return "Listening…"
	}
	if ear == "web" && jsTrim(heard) != "" {
		return "… " + jsTrim(heard)
	}
	return ""
}
