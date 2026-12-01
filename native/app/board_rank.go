package app

import (
	"net/url"
	"strings"
	"unicode"
)

type boardField struct {
	text    string
	weight  int
	snippet string
	passage bool
}

// Name, role and title matches outrank mentions in the body. A whole-field
// match gets the same multiplier as agent-search.ts and item-search.ts.
func boardRank(terms []string, fields []boardField) (score int, snippet string) {
	weakest := 0
	for _, term := range terms {
		best := -1
		points := 0
		for i, field := range fields {
			lower := strings.ToLower(field.text)
			if !strings.Contains(lower, term) {
				continue
			}
			n := 2 * field.weight
			if lower == term {
				n = 3 * field.weight
			}
			if n > points {
				best, points = i, n
			}
		}
		if best < 0 {
			return -1, ""
		}
		score += points
		if weakest == 0 || fields[best].weight < weakest {
			field := fields[best]
			weakest, snippet = field.weight, field.snippet
			if field.passage {
				snippet = boardPassage(field.text, term)
			}
		}
	}
	return score, snippet
}

func boardPassage(text, term string) string {
	runes := []rune(text)
	lower := []rune(strings.Map(unicode.ToLower, text))
	at := strings.Index(string(lower), term)
	if at < 0 {
		return ""
	}
	start := len([]rune(string(lower)[:at]))
	left, right := max(0, start-28), min(len(runes), start+len([]rune(term))+160)
	passage := strings.Join(strings.Fields(string(runes[left:right])), " ")
	if left > 0 {
		passage = "…" + passage
	}
	if right < len(runes) {
		passage += "…"
	}
	return passage
}

func boardArtifact(card Card, workspace string, terms []string) (boardRow, bool) {
	r := boardRow{id: card.ID, workspace: workspace, name: card.Name, kind: card.Kind, active: true}
	fields := []boardField{{text: card.Name, weight: 100}}
	if card.Kind == "note" {
		fields = append(fields, boardField{text: card.CustomName, weight: 100}, boardField{text: card.Content, weight: 10, passage: true})
		r.snippet = clipRunes(strings.Join(strings.Fields(card.Content), " "), 120)
	} else {
		r.snippet = card.URL
		addTab := func(title, address string) {
			line := address
			if title != "" {
				line = title + " · " + address
				fields = append(fields, boardField{text: title, weight: 60, snippet: line})
			}
			if parsed, err := url.Parse(address); err == nil {
				fields = append(fields, boardField{text: strings.TrimPrefix(parsed.Hostname(), "www."), weight: 50, snippet: line})
			}
			fields = append(fields, boardField{text: address, weight: 40, snippet: line})
		}
		addTab("", card.URL)
		for _, tab := range card.Tabs {
			addTab(tab.Title, tab.URL)
		}
	}
	score, snippet := boardRank(terms, fields)
	r.score = score
	if snippet != "" {
		r.snippet = snippet
	}
	return r, score >= 0
}
