package app

import (
	"regexp"
	"slices"
	"strings"
)

// What the prompt carries besides words (shared/attach.ts,
// shared/prompt-images.ts, prompt/draft-pictures.ts, clipboard-image.ts):
// a file goes in as its escaped path; a picture is drawn, its path kept at
// the end of the draft, out of the box's words. The shared/ ones still run in
// the daemon; no test compares the two.

var shellSafe = regexp.MustCompile(`^[A-Za-z0-9_\-./+:@,%=]$`)

// shellQuotePath is Terminal.app's escaping: `/tmp/My File.png` → `/tmp/My\ File.png`; control bytes go.
func shellQuotePath(path string) string {
	var b strings.Builder
	for _, r := range path {
		s := string(r)
		switch {
		case shellSafe.MatchString(s):
			b.WriteString(s)
		case r < ' ' || r == 0x7f:
		default:
			b.WriteString(`\` + s)
		}
	}
	return b.String()
}

// pathToken is an absolute image path in a draft, at rune offsets [start, end).
type pathToken struct {
	path       string
	start, end int
}

// namesAnotherComputer: a path that begins with two separators is one on another computer on Windows, where
// only looking at it reaches out to that host and can hand it the person's network sign-in. Never a prompt's
// picture, on any system (src/shared/prompt-images.ts · namesAnotherComputer).
func namesAnotherComputer(p string) bool {
	sep := func(b byte) bool { return b == '/' || b == '\\' }
	return len(p) >= 2 && sep(p[0]) && sep(p[1])
}

func imagePathTokens(rs []rune) []pathToken {
	var found []pathToken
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
		if rs[i] == '/' && !namesAnotherComputer(string(tok)) && pictureKindOf(string(tok)) != "" {
			found = append(found, pathToken{string(tok), i, j})
		}
		i = j
	}
	return found
}

// pictureTokens is the picture paths a draft carries, as written there, each once, in order.
func pictureTokens(text string) []string {
	rs := []rune(text)
	seen := map[string]bool{}
	tokens := []string{}
	for _, t := range imagePathTokens(rs) {
		if seen[t.path] {
			continue
		}
		seen[t.path] = true
		tokens = append(tokens, string(rs[t.start:t.end]))
	}
	return tokens
}

// shownWords is the words the box shows: the draft without its picture paths.
func shownWords(text string) string {
	out := []rune(text)
	toks := imagePathTokens(out)
	for k := len(toks) - 1; k >= 0; k-- {
		t := toks[k]
		before := t.start > 0 && isJSSpace(out[t.start-1])
		after := !before && t.end < len(out) && isJSSpace(out[t.end])
		s, e := t.start, t.end
		if before {
			s--
		}
		if after {
			e++
		}
		out = append(out[:s:s], out[e:]...)
	}
	return string(out)
}

func draftOf(words string, tokens []string) string {
	if len(tokens) == 0 {
		return words
	}
	lead := ""
	if words != "" {
		lead = words + " "
	}
	return lead + strings.Join(tokens, " ")
}

func withShownWords(text, words string) string { return draftOf(words, pictureTokens(text)) }

func withPictures(text string, paths []string) string {
	var saved []string
	for _, p := range paths {
		if p != "" {
			saved = append(saved, shellQuotePath(p))
		}
	}
	if len(saved) == 0 {
		return text
	}
	tokens := pictureTokens(text)
	all := slices.Clone(tokens)
	for _, t := range saved {
		if !slices.Contains(tokens, t) {
			all = append(all, t)
		}
	}
	return draftOf(shownWords(text), all)
}

// unescapedFields is words.split(/(?<!\\)\s+/u): white space not after a backslash parts them.
func unescapedFields(words string) []string {
	rs := []rune(words)
	out := []string{}
	var cur []rune
	for i := 0; i < len(rs); {
		if isJSSpace(rs[i]) && (i == 0 || rs[i-1] != '\\') {
			out = append(out, string(cur))
			cur = nil
			for i < len(rs) && isJSSpace(rs[i]) {
				i++
			}
			continue
		}
		cur = append(cur, rs[i])
		i++
	}
	return append(out, string(cur))
}

// withAttached puts attached paths in: pictures drawn, other files as words at the end, each once.
func withAttached(text string, paths []string) string {
	draft := text
	var pictures []string
	for _, p := range paths {
		if p == "" {
			continue
		}
		if pictureKindOf(p) != "" {
			pictures = append(pictures, p)
			continue
		}
		token := shellQuotePath(p)
		words := shownWords(draft)
		if slices.Contains(unescapedFields(words), token) {
			continue
		}
		gap := " "
		if rs := []rune(words); len(rs) == 0 || isJSSpace(rs[len(rs)-1]) {
			gap = ""
		}
		draft = withShownWords(draft, words+gap+token+" ")
	}
	return withPictures(draft, pictures)
}

func withoutPicture(text, path string) string {
	keep := []string{}
	for _, t := range pictureTokens(text) {
		if toks := imagePathTokens([]rune(t)); len(toks) == 0 || toks[0].path != path {
			keep = append(keep, t)
		}
	}
	return draftOf(shownWords(text), keep)
}

func withoutLastPicture(text string) string {
	t := pictureTokens(text)
	return draftOf(shownWords(text), t[:max(0, len(t)-1)])
}

// imageAttachmentName is a pasted picture's safe, timestamped name.
func imageAttachmentName(mime, stamp string) string {
	sub := ""
	if strings.HasPrefix(mime, "image/") {
		sub = mime[len("image/"):]
	}
	lower := jsLower(sub)
	cleaned := regexp.MustCompile(`[^a-z0-9]`).ReplaceAllString(lower, "")
	ext := map[string]string{"jpeg": "jpg", "svg+xml": "svg"}[lower]
	if ext == "" {
		ext = cleaned
	}
	if ext == "" {
		ext = "png"
	}
	return "pasted-image-" + stamp + "." + ext
}
