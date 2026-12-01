package app

import (
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

// The sites a browser card holds, as its search result shows them
// (site-lines.ts): each its title, then its whole address, the sites a search
// word lands on first (the showing one first among them), the words marked.
// Pure; texts are cut by UTF-16 units, as the TS cuts them.

const sitesShown = 3 // SITES_SHOWN

type markPart struct {
	text string
	mark bool
}

type siteLine struct {
	id          string
	title, url  []markPart
	active, hit bool
}

// termsOf is a query's words, lowercased (JS split on \s+).
func termsOf(query string) []string {
	return strings.FieldsFunc(strings.ToLower(query), func(r rune) bool { return unicode.IsSpace(r) || r == '\ufeff' })
}

// readableURL is decodeURI: %-escapes decoded where they decode, the address itself where it throws.
func readableURL(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); {
		if raw[i] != '%' {
			b.WriteByte(raw[i])
			i++
			continue
		}
		if i+2 >= len(raw) || !isHex(raw[i+1]) || !isHex(raw[i+2]) {
			return raw
		}
		v, _ := strconv.ParseUint(raw[i+1:i+3], 16, 8)
		if v < 0x80 {
			if strings.IndexByte(";/?:@&=+$,#", byte(v)) >= 0 {
				b.WriteString(raw[i : i+3]) // reserved: left as it was written
			} else {
				b.WriteByte(byte(v))
			}
			i += 3
			continue
		}
		// A multi-byte character: every byte escaped, and valid UTF-8 together.
		n := 0
		switch {
		case v&0xe0 == 0xc0:
			n = 2
		case v&0xf0 == 0xe0:
			n = 3
		case v&0xf8 == 0xf0:
			n = 4
		default:
			return raw
		}
		seq := []byte{byte(v)}
		j := i + 3
		for k := 1; k < n; k++ {
			if j+2 >= len(raw) || raw[j] != '%' || !isHex(raw[j+1]) || !isHex(raw[j+2]) {
				return raw
			}
			c, _ := strconv.ParseUint(raw[j+1:j+3], 16, 8)
			seq = append(seq, byte(c))
			j += 3
		}
		if r, size := utf8.DecodeRune(seq); r == utf8.RuneError || size != n {
			return raw
		}
		b.Write(seq)
		i = j
	}
	return b.String()
}

// jsLower is toLowerCase by UTF-16 unit for what the marks index into (the
// cases where it changes a text's length are not marked anywhere: see markParts).
func lowerUnits(text []uint16) []uint16 {
	return utf16.Encode([]rune(strings.ToLower(string(utf16.Decode(text)))))
}

func indexUnits(hay, needle []uint16, from int) int {
	for i := from; i+len(needle) <= len(hay); i++ {
		if slices.Equal(hay[i:i+len(needle)], needle) {
			return i
		}
	}
	return -1
}

// markParts cuts text into runs, the runs that are a search word marked;
// case-insensitive, the longest word first.
func markParts(text string, terms []string) []markPart {
	if text == "" {
		return nil
	}
	units := utf16.Encode([]rune(text))
	lower := lowerUnits(units)
	marked := make([]bool, len(units))
	sorted := slices.Clone(terms)
	slices.SortStableFunc(sorted, func(a, b string) int { return len(utf16.Encode([]rune(b))) - len(utf16.Encode([]rune(a))) })
	for _, term := range sorted {
		t := utf16.Encode([]rune(term))
		if len(t) == 0 {
			continue
		}
		for at := indexUnits(lower, t, 0); at >= 0; at = indexUnits(lower, t, at+len(t)) {
			for i := at; i < at+len(t) && i < len(marked); i++ {
				marked[i] = true
			}
		}
	}
	var parts []markPart
	var run []uint16
	flush := func(mark bool) {
		if len(run) > 0 {
			parts = append(parts, markPart{text: string(utf16.Decode(run)), mark: mark})
			run = nil
		}
	}
	for i := range units {
		if i > 0 && marked[i] != marked[i-1] {
			flush(marked[i-1])
		}
		run = append(run, units[i])
	}
	flush(marked[len(units)-1])
	return parts
}

// siteLines is a browser card's sites for a query, up to max, and how many it leaves out.
func siteLines(card Card, query string, limit int) ([]siteLine, int) {
	terms := termsOf(query)
	activeID := activeBrowserTab(card).ID
	type ranked struct {
		line  siteLine
		order int
	}
	var all []ranked
	for order, tab := range browserTabs(card) {
		u := readableURL(tab.URL)
		hay := strings.ToLower(tab.Title + "\n" + u + "\n" + tab.URL)
		line := siteLine{id: tab.ID, title: markParts(tab.Title, terms), url: markParts(u, terms), active: tab.ID == activeID}
		for _, t := range terms {
			if strings.Contains(hay, t) {
				line.hit = true
			}
		}
		all = append(all, ranked{line, order})
	}
	rank := func(l siteLine) int {
		n := 0
		if !l.hit {
			n += 2
		}
		if !l.active {
			n++
		}
		return n
	}
	slices.SortStableFunc(all, func(a, b ranked) int {
		if d := rank(a.line) - rank(b.line); d != 0 {
			return d
		}
		return a.order - b.order
	})
	var lines []siteLine
	for i, r := range all {
		if i < limit {
			lines = append(lines, r.line)
		}
	}
	return lines, max(0, len(all)-limit)
}
