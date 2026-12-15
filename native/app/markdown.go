package app

import (
	"regexp"
	"strings"
)

// The transcript's markdown: src/renderer/src/markdown.ts, ported to the
// node (markdown_oracle_test.go asks the TS on random documents). Its
// delimiters are ASCII, so it reads bytes where the TS reads UTF-16 units;
// its \s and . are JavaScript's, spelled out for RE2.

type MdInline struct {
	Type     string     `json:"type"` // text strong em code link
	Value    string     `json:"value,omitempty"`
	Href     string     `json:"href,omitempty"` // a link's destination: a web page
	Children []MdInline `json:"children,omitempty"`
}

type MdBlock struct {
	Type     string         `json:"type"` // paragraph heading code list table
	Level    int            `json:"level,omitempty"`
	Lang     *string        `json:"lang,omitempty"`
	Value    string         `json:"value,omitempty"`
	Ordered  bool           `json:"ordered,omitempty"`
	Children []MdInline     `json:"children,omitempty"`
	Items    [][]MdInline   `json:"items,omitempty"`
	Align    []*string      `json:"align,omitempty"`
	Head     [][]MdInline   `json:"head,omitempty"`
	Rows     [][][]MdInline `json:"rows,omitempty"`
}

const (
	jsSpace = `\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`
	jsDot   = `[^\n\r\x{2028}\x{2029}]`
)

var (
	headingRE   = regexp.MustCompile(`^(#{1,6})[` + jsSpace + `]+(` + jsDot + `*)$`)
	listRE      = regexp.MustCompile(`^([` + jsSpace + `]*)([-*+]|[0-9]+[.)])[` + jsSpace + `]+(` + jsDot + `*)$`)
	fenceOpenRE = regexp.MustCompile("^```(" + jsDot + "*)$")
	fenceEndRE  = regexp.MustCompile("^```[" + jsSpace + "]*$")
	tableRuleRE = regexp.MustCompile(`^:?-+:?$`)
	// linkHrefRE is markdown.ts · LINK_HREF_RE: a web page only, with no space,
	// bracket or angle in it (external-url.ts allows the same destinations).
	linkHrefRE = regexp.MustCompile(`(?i)^https?://[^` + jsSpace + `()<>]+$`)
	crlf       = regexp.MustCompile(`\r\n?`)
)

func splitRow(line string, codeSpans bool) []string {
	row := jsTrim(line)
	row = strings.TrimPrefix(row, "|")
	if strings.HasSuffix(row, "|") && !strings.HasSuffix(row, `\|`) {
		row = row[:len(row)-1]
	}
	var cells []string
	var cell strings.Builder
	inCode := false
	for k := 0; k < len(row); k++ {
		c := row[k]
		switch {
		case c == '\\' && k+1 < len(row) && row[k+1] == '|':
			cell.WriteByte('|')
			k++
		case c == '`' && codeSpans:
			inCode = !inCode
			cell.WriteByte(c)
		case c == '|' && !inCode:
			cells = append(cells, jsTrim(cell.String()))
			cell.Reset()
		default:
			cell.WriteByte(c)
		}
	}
	if inCode {
		return splitRow(line, false)
	}
	return append(cells, jsTrim(cell.String()))
}

func tableRule(line string) []*string {
	if !strings.Contains(line, "|") {
		return nil
	}
	cells := splitRow(line, true)
	for _, c := range cells {
		if !tableRuleRE.MatchString(c) {
			return nil
		}
	}
	out := make([]*string, len(cells))
	for i, c := range cells {
		l, r := strings.HasPrefix(c, ":"), strings.HasSuffix(c, ":")
		switch {
		case l && r:
			out[i] = ptr("center")
		case r:
			out[i] = ptr("right")
		case l:
			out[i] = ptr("left")
		}
	}
	return out
}

func tableAt(lines []string, at int) (MdBlock, int, bool) {
	header := lines[at]
	if !strings.Contains(header, "|") || at+1 >= len(lines) {
		return MdBlock{}, 0, false
	}
	align := tableRule(lines[at+1])
	head := splitRow(header, true)
	if align == nil || len(align) != len(head) {
		return MdBlock{}, 0, false
	}
	b := MdBlock{Type: "table", Align: align, Rows: [][][]MdInline{}}
	for _, c := range head {
		b.Head = append(b.Head, ParseInline(c))
	}
	i := at + 2
	for i < len(lines) && jsTrim(lines[i]) != "" && strings.Contains(lines[i], "|") {
		cells := splitRow(lines[i], true)
		row := make([][]MdInline, len(head))
		for k := range row {
			c := ""
			if k < len(cells) {
				c = cells[k]
			}
			row[k] = ParseInline(c)
		}
		b.Rows = append(b.Rows, row)
		i++
	}
	return b, i, true
}

func isWordByte(src string, k int) bool {
	if k < 0 || k >= len(src) {
		return false
	}
	c := src[k]
	return c == '_' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

func at(src string, k int) byte {
	if k < 0 || k >= len(src) {
		return 0
	}
	return src[k]
}

func findEmphasisClose(src string, from int, delim byte) int {
	for k := from; k < len(src); k++ {
		if src[k] != delim || at(src, k+1) == delim || at(src, k-1) == delim {
			continue
		}
		if delim == '_' && isWordByte(src, k+1) {
			continue
		}
		return k
	}
	return -1
}

// linkAt is markdown.ts · linkAt: a link "[label](https://…)" starting at i, its
// label still raw, or ok false when those brackets are not one (nothing after
// the (, an empty label, a destination that is not a web page).
func linkAt(src string, i int) (label, href string, end int, ok bool) {
	if at(src, i) != '[' {
		return
	}
	close := strings.IndexByte(src[i+1:], ']')
	if close < 0 {
		return
	}
	close += i + 1
	if at(src, close+1) != '(' {
		return
	}
	stop := strings.IndexByte(src[close+2:], ')')
	if stop < 0 {
		return
	}
	stop += close + 2
	label, href = src[i+1:close], src[close+2:stop]
	if jsTrim(label) == "" || !linkHrefRE.MatchString(href) {
		return
	}
	return label, href, stop + 1, true
}

// ParseInline is markdown.ts · parseInline.
func ParseInline(src string) []MdInline {
	out := []MdInline{}
	var text strings.Builder
	flush := func() {
		if text.Len() > 0 {
			out = append(out, MdInline{Type: "text", Value: text.String()})
			text.Reset()
		}
	}
	for i := 0; i < len(src); {
		c := src[i]
		if c == '`' {
			if j := strings.IndexByte(src[i+1:], '`'); j >= 0 {
				j += i + 1
				flush()
				out = append(out, MdInline{Type: "code", Value: src[i+1 : j]})
				i = j + 1
				continue
			}
		}
		if c == '[' {
			if label, href, end, ok := linkAt(src, i); ok {
				flush()
				out = append(out, MdInline{Type: "link", Href: href, Children: ParseInline(label)})
				i = end
				continue
			}
		}
		if (c == '*' || c == '_') && at(src, i+1) == c {
			delim := string([]byte{c, c})
			if j := strings.Index(src[min(i+2, len(src)):], delim); j >= 0 {
				j += i + 2
				flush()
				out = append(out, MdInline{Type: "strong", Children: ParseInline(src[i+2 : j])})
				i = j + 2
				continue
			}
		}
		if c == '*' || c == '_' {
			if !(c == '_' && isWordByte(src, i-1)) {
				if j := findEmphasisClose(src, i+1, c); j > i {
					flush()
					out = append(out, MdInline{Type: "em", Children: ParseInline(src[i+1 : j])})
					i = j + 1
					continue
				}
			}
		}
		text.WriteByte(c)
		i++
	}
	flush()
	return out
}

// ParseMarkdown is markdown.ts · parseMarkdown.
func ParseMarkdown(src string) []MdBlock {
	lines := strings.Split(crlf.ReplaceAllString(src, "\n"), "\n")
	blocks := []MdBlock{}
	var para []string
	flushPara := func() {
		if len(para) > 0 {
			blocks = append(blocks, MdBlock{Type: "paragraph", Children: ParseInline(strings.Join(para, " "))})
			para = nil
		}
	}
	for i := 0; i < len(lines); {
		line := lines[i]
		if m := fenceOpenRE.FindStringSubmatch(line); m != nil {
			flushPara()
			var lang *string
			if l := jsTrim(m[1]); l != "" {
				lang = ptr(l)
			}
			var body []string
			i++
			for i < len(lines) && !fenceEndRE.MatchString(lines[i]) {
				body = append(body, lines[i])
				i++
			}
			i++
			blocks = append(blocks, MdBlock{Type: "code", Lang: lang, Value: strings.Join(body, "\n")})
			continue
		}
		if t, end, ok := tableAt(lines, i); ok {
			flushPara()
			blocks = append(blocks, t)
			i = end
			continue
		}
		if m := headingRE.FindStringSubmatch(line); m != nil {
			flushPara()
			blocks = append(blocks, MdBlock{Type: "heading", Level: len(m[1]), Children: ParseInline(jsTrim(m[2]))})
			i++
			continue
		}
		if m := listRE.FindStringSubmatch(line); m != nil {
			flushPara()
			ordered := strings.ContainsAny(m[2], "0123456789")
			items := [][]MdInline{}
			for i < len(lines) {
				n := listRE.FindStringSubmatch(lines[i])
				if n == nil || strings.ContainsAny(n[2], "0123456789") != ordered {
					break
				}
				items = append(items, ParseInline(n[3]))
				i++
			}
			blocks = append(blocks, MdBlock{Type: "list", Ordered: ordered, Items: items})
			continue
		}
		if jsTrim(line) == "" {
			flushPara()
			i++
			continue
		}
		para = append(para, line)
		i++
	}
	flushPara()
	return blocks
}
