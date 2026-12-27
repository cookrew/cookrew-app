package app

import (
	"math"
	"math/big"
	"strconv"
	"strings"
	"sync"
	"unicode"
)

// The full view's words, as pure functions: the deck's ages and token counts
// (stage/deck-words.ts), a translation's pieces and its echo check
// (shared/translate.ts, shared/translate-check.ts), a prompt's pictures
// (shared/prompt-images.ts), and a secret's name and a new card's name and
// spot (shared/secret-slot.ts, zoom/make-card.ts). The shared/ ones still
// run in the daemon; no test compares the two.

// isJSSpace is JavaScript's \s: white space and line terminators.
func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

func jsLineTerm(r rune) bool { return r == '\n' || r == '\r' || r == 0x2028 || r == 0x2029 }

// jsToFixed is Number.prototype.toFixed: the exact value, halves away from zero.
func jsToFixed(x float64, digits int) string {
	neg := x < 0
	if neg {
		x = -x
	}
	exact := new(big.Float).SetFloat64(x).Text('f', 1100)
	dot := strings.IndexByte(exact, '.')
	whole, frac := exact[:dot], exact[dot+1:]
	keep := whole + frac[:digits]
	up := frac[digits] >= '5'
	n := new(big.Int)
	n.SetString(keep, 10)
	if up {
		n.Add(n, big.NewInt(1))
	}
	s := n.String()
	for len(s) <= digits {
		s = "0" + s
	}
	out := s
	if digits > 0 {
		out = s[:len(s)-digits] + "." + s[len(s)-digits:]
	}
	if neg && strings.Trim(out, "0.") != "" {
		out = "-" + out
	}
	return out
}

// ageWords is how long, as Claude's agents list says it: 42s, 6m 38s, 1h 05m.
func ageWords(ms float64) string {
	s := int(math.Max(0, math.Floor(ms/1000)))
	if s < 60 {
		return strconv.Itoa(s) + "s"
	}
	m := s / 60
	if m < 60 {
		return strconv.Itoa(m) + "m " + pad2(s%60) + "s"
	}
	return strconv.Itoa(m/60) + "h " + pad2(m%60) + "m"
}

func pad2(n int) string {
	if n < 10 {
		return "0" + strconv.Itoa(n)
	}
	return strconv.Itoa(n)
}

// tokenWords is tokens as Claude's agents list counts them: 260.6k.
func tokenWords(n float64) string {
	if n < 1000 {
		return strconv.FormatFloat(n, 'f', -1, 64)
	}
	if n < 1_000_000 {
		return jsToFixed(n/1000, 1) + "k"
	}
	return jsToFixed(n/1_000_000, 2) + "M"
}

func monitoringWord(n int) string { return "monitoring · " + strconv.Itoa(n) }

// TranslateLanguage is a language the menu offers: its endonym, and the English name the model is asked for.
type TranslateLanguage struct{ Code, Name, Label string }

var translateLanguages = []TranslateLanguage{
	{"en", "English", "English"},
	{"zh-Hans", "简体中文", "Simplified Chinese"},
	{"zh-Hant", "繁體中文", "Traditional Chinese"},
	{"ja", "日本語", "Japanese"},
	{"ko", "한국어", "Korean"},
	{"vi", "Tiếng Việt", "Vietnamese"},
	{"th", "ไทย", "Thai"},
	{"id", "Bahasa Indonesia", "Indonesian"},
	{"hi", "हिन्दी", "Hindi"},
	{"ar", "العربية", "Arabic"},
	{"es", "Español", "Spanish"},
	{"pt", "Português", "Portuguese"},
	{"fr", "Français", "French"},
	{"de", "Deutsch", "German"},
	{"ru", "Русский", "Russian"},
}

func languageByCode(code string) *TranslateLanguage {
	for i := range translateLanguages {
		if translateLanguages[i].Code == code {
			return &translateLanguages[i]
		}
	}
	return nil
}

// languageName is TerminalOverlay.tsx's: the endonym, the code, or "another language".
func languageName(code string) string {
	if code == "" {
		return "another language"
	}
	if l := languageByCode(code); l != nil {
		return l.Name
	}
	return code
}

// The piece sizes: a local 1.5b model, and a hosted one.
const (
	translateChunkChars = 1200
	remoteChunkChars    = 24_000
)

var translateFailureText = map[string]string{
	"disabled":        "Sous is switched off for this launch, so nothing was translated.",
	"unreachable":     "Sous could not be reached — is Ollama running on this machine?",
	"model-missing":   "Sous is running but the translation model is not pulled.",
	"timeout":         "Sous did not finish in time; the transcript is unchanged.",
	"too-long":        "This checkpoint is too long to translate in one go.",
	"unauthorized":    "The translation service rejected the key in ~/.cookrew/sous.json.",
	"rate-limited":    "The translation service is rate-limiting; try again shortly.",
	"server-error":    "Sous answered with an error — the model may still be loading. Try again shortly.",
	"request-failed":  "This view could not make the translation request.",
	"unusable-output": "Sous replied with something that was not a translation.",
}

type tSegment struct {
	text   string
	fenced bool
}

// splitForTranslation cuts text into pieces of at most limit (UTF-16) where a reader would: fences whole, then paragraphs, lines, sentences, words.
func splitForTranslation(text string, limit int) []string {
	if strings.TrimFunc(text, isJSSpace) == "" {
		return []string{}
	}
	atoms := []tSegment{}
	for _, seg := range splitFences(text) {
		if seg.fenced {
			atoms = append(atoms, seg)
			continue
		}
		for _, para := range splitKeepingFn(seg.text, matchNewlines(2)) {
			for _, u := range packUnits(para, limit) {
				atoms = append(atoms, tSegment{u, false})
			}
		}
	}
	pieces := []string{}
	buf := ""
	for _, a := range atoms {
		if a.fenced {
			if buf != "" {
				pieces = append(pieces, buf)
			}
			buf = ""
			pieces = append(pieces, a.text)
			continue
		}
		if buf != "" && jsLen(buf)+jsLen(a.text) > limit {
			pieces = append(pieces, buf)
			buf = ""
		}
		buf += a.text
	}
	if buf != "" {
		pieces = append(pieces, buf)
	}
	return pieces
}

func splitFences(text string) []tSegment {
	out := []tSegment{}
	last, from := 0, 0
	for {
		i := strings.Index(text[from:], "```")
		if i < 0 {
			break
		}
		open := from + i
		end := len(text)
		if j := strings.Index(text[open+3:], "```"); j >= 0 {
			end = open + 3 + j + 3
		}
		if open > last {
			out = append(out, tSegment{text[last:open], false})
		}
		out = append(out, tSegment{text[open:end], true})
		last, from = end, end
		if end == len(text) {
			break
		}
	}
	if last < len(text) {
		out = append(out, tSegment{text[last:], false})
	}
	return out
}

// A matcher finds the next separator at or after byte i: its start and end, or -1.
type sepMatch func(s string, i int) (int, int)

func matchNewlines(atLeast int) sepMatch {
	return func(s string, i int) (int, int) {
		for k := i; k < len(s); k++ {
			if s[k] != '\n' {
				continue
			}
			if atLeast == 1 {
				return k, k + 1
			}
			e := k
			for e < len(s) && s[e] == '\n' {
				e++
			}
			if e-k >= atLeast {
				return k, e
			}
			k = e - 1
		}
		return -1, -1
	}
}

// matchSpace is \s+, after one of .!?。！？ when sentence is set.
func matchSpace(sentence bool) sepMatch {
	return func(s string, i int) (int, int) {
		prev := rune(-1)
		if i > 0 {
			prev = lastRune(s[:i])
		}
		for k, r := range s[i:] {
			k += i
			if isJSSpace(r) && (!sentence || strings.ContainsRune(".!?。！？", prev)) {
				e := k
				for e < len(s) {
					r2, n := decodeRune(s[e:])
					if !isJSSpace(r2) {
						break
					}
					e += n
				}
				return k, e
			}
			prev = r
		}
		return -1, -1
	}
}

func lastRune(s string) rune {
	rs := []rune(s)
	return rs[len(rs)-1]
}

func decodeRune(s string) (rune, int) {
	for _, r := range s {
		return r, len(string(r))
	}
	return 0, 0
}

// splitKeepingFn splits on a separator, keeping it on the piece before.
func splitKeepingFn(text string, m sepMatch) []string {
	out := []string{}
	last := 0
	for last <= len(text) {
		a, b := m(text, last)
		if a < 0 {
			break
		}
		out = append(out, text[last:b])
		last = b
	}
	if last < len(text) {
		out = append(out, text[last:])
	}
	return out
}

func packUnits(text string, limit int) []string {
	if jsLen(text) <= limit {
		return []string{text}
	}
	out := []string{}
	buf := ""
	for _, u := range finestUnits(text, limit) {
		if buf != "" && jsLen(buf)+jsLen(u) > limit {
			out = append(out, buf)
			buf = ""
		}
		if jsLen(u) > limit && buf == "" {
			out = append(out, u)
			continue
		}
		buf += u
	}
	if buf != "" {
		out = append(out, buf)
	}
	return out
}

func finestUnits(text string, limit int) []string {
	fits := func(xs []string) bool {
		for _, x := range xs {
			if jsLen(x) > limit {
				return false
			}
		}
		return true
	}
	lines := splitKeepingFn(text, matchNewlines(1))
	if fits(lines) {
		return lines
	}
	sentences := []string{}
	for _, l := range lines {
		if jsLen(l) <= limit {
			sentences = append(sentences, l)
		} else {
			sentences = append(sentences, splitKeepingFn(l, matchSpace(true))...)
		}
	}
	if fits(sentences) {
		return sentences
	}
	words := []string{}
	for _, s := range sentences {
		if jsLen(s) <= limit {
			words = append(words, s)
		} else {
			words = append(words, splitKeepingFn(s, matchSpace(false))...)
		}
	}
	return words
}

// The scripts a translation into each language must show (translate-check.ts).
var translateScripts = map[string][][2]rune{
	"zh-Hans": {{0x4E00, 0x9FFF}},
	"zh-Hant": {{0x4E00, 0x9FFF}},
	"ja":      {{0x3040, 0x30FF}, {0x4E00, 0x9FFF}},
	"ko":      {{0xAC00, 0xD7AF}, {0x1100, 0x11FF}},
	"th":      {{0x0E00, 0x0E7F}},
	"hi":      {{0x0900, 0x097F}},
	"ar":      {{0x0600, 0x06FF}},
	"ru":      {{0x0400, 0x04FF}},
}

// looksUntranslated: a long enough source came back with no letter of the target's script.
func looksUntranslated(src, output, code string) bool {
	if languageByCode(code) == nil {
		return false
	}
	ranges, ok := translateScripts[code]
	if !ok {
		return false
	}
	letters := 0
	for _, r := range src {
		if unicode.IsLetter(r) {
			letters++
		}
	}
	if letters < 40 {
		return false
	}
	for _, r := range output {
		for _, rg := range ranges {
			if r >= rg[0] && r <= rg[1] {
				return false
			}
		}
	}
	return true
}

var imageMime = map[string]string{"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}

// mediaMime is prompt-images.ts · MEDIA_MIME: a video or a PDF a prompt names is drawn as a picture too,
// the one QuickLook makes of it (prompt-image.ts · quickLookThumbnail).
var mediaMime = map[string]string{"mov": "video/quicktime", "mp4": "video/mp4", "m4v": "video/x-m4v", "webm": "video/webm", "pdf": "application/pdf"}

// pictureKindOf is prompt-images.ts · pictureKindOf: "image", "video", "pdf", or "" for what is not drawn.
// The extension is lowered as JavaScript lowers it (jsLower), as the TS does.
func pictureKindOf(path string) string {
	dot := strings.LastIndexByte(path, '.')
	if dot < 0 || dot < strings.LastIndexByte(path, '/') {
		return ""
	}
	ext := jsLower(path[dot+1:])
	switch {
	case imageMime[ext] != "":
		return "image"
	case ext == "pdf":
		return "pdf"
	case mediaMime[ext] != "":
		return "video"
	}
	return ""
}

// imagePathsKept is how many prompts' paths stay read.
const imagePathsKept = 512

// imagePathsRead are the paths of the prompts read so far: a transcript in view asked for
// each turn's again on every frame, and reading one walks its prompt rune by rune.
var imagePathsRead struct {
	sync.Mutex
	of map[string][]string
}

// imagePathsIn is the absolute image paths a prompt names, once each, in order (backslash escapes keep a space in one).
// The list is shared with later calls: it is not the caller's to change.
func imagePathsIn(text string) []string {
	if !strings.Contains(text, "/") {
		return []string{} // a path starts with one
	}
	m := &imagePathsRead
	m.Lock()
	out, ok := m.of[text]
	m.Unlock()
	if ok {
		return out
	}
	out = readImagePaths(text)
	out = out[:len(out):len(out)]
	m.Lock()
	if m.of == nil || len(m.of) >= imagePathsKept {
		m.of = map[string][]string{}
	}
	m.of[text] = out
	m.Unlock()
	return out
}

// readImagePaths reads the paths out of the prompt (imagePathsIn keeps them).
func readImagePaths(text string) []string {
	rs := []rune(text)
	seen := map[string]bool{}
	out := []string{}
	for i := 0; i < len(rs); {
		var tok []rune
		j := i
		for j < len(rs) {
			if rs[j] == '\\' && j+1 < len(rs) && !jsLineTerm(rs[j+1]) {
				tok = append(tok, rs[j+1])
				j += 2
				continue
			}
			if rs[j] != '\\' && !isJSSpace(rs[j]) {
				tok = append(tok, rs[j])
				j++
				continue
			}
			break
		}
		if j == i {
			i++
			continue
		}
		raw := string(rs[i:j])
		i = j
		if !strings.HasPrefix(raw, "/") {
			continue
		}
		path := string(tok)
		if namesAnotherComputer(path) || pictureKindOf(path) == "" || seen[path] {
			continue
		}
		seen[path] = true
		out = append(out, path)
	}
	return out
}

// freeName is base, or "base 2", "base 3"… — the first no name in taken is.
func freeName(base string, taken []string) string {
	used := map[string]bool{}
	for _, t := range taken {
		used[strings.ToLower(t)] = true
	}
	if !used[strings.ToLower(base)] {
		return base
	}
	for n := 2; ; n++ {
		name := base + " " + strconv.Itoa(n)
		if !used[strings.ToLower(name)] {
			return name
		}
	}
}
