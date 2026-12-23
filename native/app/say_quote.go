package app

import (
	"regexp"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// The words of a held sentence (say_hold.go): which sentence a point in a message is in, and how a
// reply to it is said to the agent.

// sayQuoteMost is the longest quote a reply carries, in runes: enough to say which words are meant.
const sayQuoteMost = 280

// sayMarker is a line's Markdown mark (a list's dash or number, a heading's #, a quote's >), which
// is no part of its sentence.
var sayMarker = regexp.MustCompile(`^(?:[-*•▸]\s+|#{1,6}\s+|>\s*|\d{1,3}[.)]\s+)+`)

// saidQuote is a reply's quote at the head of the words sent (quotedSay).
var saidQuote = regexp.MustCompile(`^Re: “[^”]*” — `)

// sentenceAt is the sentence of text at the UTF-16 offset at, as offsets, its spaces and its
// line's mark left out. A point on an empty line takes the sentence after it, and past the last
// one the last. Text with no words gives 0, 0.
func sentenceAt(text string, at int) (from, to int) {
	u := utf16.Encode([]rune(text))
	start := 0
	take := func(end int) bool { // the sentence start..end, if it has words
		a, b := start, end
		for a < b && isJSSpace(rune(u[a])) {
			a++
		}
		for b > a && isJSSpace(rune(u[b-1])) {
			b--
		}
		// Every mark is one UTF-16 unit a rune.
		a += utf8.RuneCountInString(sayMarker.FindString(string(utf16.Decode(u[a:b]))))
		if a < b {
			from, to = a, b
		}
		return a < b && at < end
	}
	for i := 0; i < len(u); i++ {
		if u[i] == '\n' {
			if take(i + 1) {
				return from, to
			}
			start = i + 1
			continue
		}
		if !sentenceEnds(u, start, i) {
			continue
		}
		for i+1 < len(u) && strings.ContainsRune(`”’」』）)"'*_`+"`", rune(u[i+1])) {
			i++
		}
		if take(i + 1) {
			return from, to
		}
		start = i + 1
	}
	take(len(u))
	return from, to
}

// sentenceEnds reports whether the unit at i ends the sentence begun at start. A full stop inside a
// name, a number or a path does not, nor a list's "1." or a short form's ("e.g.").
func sentenceEnds(u []uint16, start, i int) bool {
	switch u[i] {
	case '。', '！', '？':
		return i+1 >= len(u) || u[i+1] != '。' && u[i+1] != '！' && u[i+1] != '？'
	case '.', '!', '?':
	default:
		return false
	}
	next := i + 1
	for next < len(u) && strings.ContainsRune(`”’)"'*_`+"`", rune(u[next])) {
		next++
	}
	if next < len(u) && !isJSSpace(rune(u[next])) {
		return false
	}
	if u[i] != '.' {
		return true
	}
	word := i
	for word > start && !isJSSpace(rune(u[word-1])) {
		word--
	}
	w := strings.TrimLeft(string(utf16.Decode(u[word:i])), "(“\"'")
	if strings.Trim(w, "0123456789") == "" {
		return strings.TrimSpace(string(utf16.Decode(u[start:word]))) != "" // "in 2026." ends one, "1." opens an item
	}
	return w != "e.g" && w != "i.e" && w != "vs"
}

// quotedSay is words said about quote, on one line: an agent's line reads a break as its Enter.
func quotedSay(quote, words string) string {
	if quote == "" || jsTrim(words) == "" {
		return words
	}
	return "Re: “" + quote + "” — " + words
}

// sayQuoteOf is a sentence as a reply quotes it: one line, no closing quote inside, cut when long.
func sayQuoteOf(said string) string {
	q := strings.NewReplacer("“", "‘", "”", "’").Replace(strings.Join(strings.Fields(said), " "))
	if rs := []rune(q); len(rs) > sayQuoteMost {
		q = strings.TrimSpace(string(rs[:sayQuoteMost])) + "…"
	}
	return q
}

// takeQuote is the words for agent id with the quote its box carries, which goes with them; back
// puts the quote in the box again when they did not go.
func (s *Store) takeQuote(id, words string) (said string, back func()) {
	quote := s.quotes[id]
	if quote == "" || jsTrim(words) == "" {
		return words, func() {}
	}
	delete(s.quotes, id)
	return quotedSay(quote, words), func() {
		if s.quotes[id] == "" {
			s.setQuote(id, quote)
		}
	}
}

func (s *Store) setQuote(id, quote string) {
	if s.quotes == nil {
		s.quotes = map[string]string{}
	}
	s.quotes[id] = quote
}
