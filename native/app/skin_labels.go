package app

import (
	"strings"
	"unicode"
)

// THE LABEL LANGUAGE A SKIN SPEAKS (skin-look.ts: porcelain-deck.ts and pixel-bloom.ts set
// --font-mono to their text face and text-transform: none on every label; code, the
// terminal and a tool's own output keep a true mono).
//
// The app's labels are mono capitals, tracked (WORKING, ARTIFACTS, 4 AGENTS). Under a skin
// whose card says "sentence case everywhere, no all-caps eyebrows" — Porcelain Deck, Pixel
// Bloom — a label is set in the skin's text face, in sentence case, untracked. Every other
// skin is unchanged: mono() is Mono, caps() is Caps, track() is its argument.
//
// Code keeps Mono itself (markdown's code, the terminal, the log, pair codes): only a label
// asks k.mono().

// sentenceLabels is whether the worn skin writes labels in its text face and sentence case.
func (k Ink) sentenceLabels() bool { return k.isPorcelain() || k.isBloom() }

// mono is a label's face: Mono, or the skin's own text face.
func (k Ink) mono() string {
	switch {
	case k.isPorcelain():
		return facePorcelainText
	case k.isBloom():
		return faceBloom
	}
	return Mono
}

// caps is a label's case: capitals, or — under a sentence-case skin — the words as written,
// and a label written in capitals (a literal "RELEASE ROOM") in sentence case.
func (k Ink) caps(s string) string {
	if !k.sentenceLabels() {
		return Caps(s)
	}
	return sentenceCase(s)
}

// track is a label's tracking: what it was given, or none under a sentence-case skin.
func (k Ink) track(v float32) float32 {
	if k.sentenceLabels() {
		return 0
	}
	return v
}

// keptUpper are the words a sentence-case label keeps in capitals.
var keptUpper = map[string]bool{
	"AI": true, "API": true, "CLI": true, "CPU": true, "GPU": true, "MCP": true, "PR": true, "PRS": true,
	"URL": true, "ID": true, "OK": true, "SSH": true, "FTP": true, "FTPS": true, "HITL": true, "UI": true,
	"OS": true, "QR": true, "TOTP": true, "IP": true, "LAN": true, "VPN": true, "TCP": true, "HTTP": true,
	"HTTPS": true, "MAC": false, "PDF": true, "PNG": true, "JSON": true, "LLM": true, "GPT": true, "IOS": false,
}

// sentenceCase turns a label written in capitals into a sentence: its first letter up, the
// rest down, known acronyms kept. A label with any lower-case letter is left as written.
func sentenceCase(s string) string {
	if strings.ToUpper(s) != s || strings.ToLower(s) == s {
		return s
	}
	words := strings.Fields(s)
	first := true
	var b strings.Builder
	rest := s
	for _, w := range words {
		at := strings.Index(rest, w)
		b.WriteString(rest[:at])
		rest = rest[at+len(w):]
		core := strings.TrimFunc(w, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
		switch {
		case keptUpper[core]:
			b.WriteString(w)
		case core == "IOS":
			b.WriteString(strings.Replace(w, "IOS", "iOS", 1))
		case core == "MAC":
			b.WriteString(strings.Replace(w, "MAC", "Mac", 1))
		default:
			lower := strings.ToLower(w)
			if first {
				lower = upperFirstLetter(lower)
			}
			b.WriteString(lower)
		}
		if core != "" {
			first = false
		}
	}
	b.WriteString(rest)
	return b.String()
}

// upperFirstLetter puts the first letter of s (past any mark or digit) in capitals.
func upperFirstLetter(s string) string {
	for i, r := range s {
		if unicode.IsLetter(r) {
			return s[:i] + string(unicode.ToUpper(r)) + s[i+len(string(r)):]
		}
	}
	return s
}
