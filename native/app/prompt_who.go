package app

import (
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Who the words go to (prompt/WhoPicker.tsx, prompt/who-keys.ts,
// prompt/item-user.ts): the filter, the order ↑ ↓ move through, and the rows.
// Checked against the TS (prompt_oracle_test.go).

// jsLower is String.prototype.toLowerCase: İ keeps its dot, a word's last Σ is ς.
func jsLower(s string) string {
	rs := []rune(s)
	var b strings.Builder
	for i, r := range rs {
		switch r {
		case 'İ':
			b.WriteString("i\u0307")
			continue
		case 'Σ':
			if finalSigma(rs, i) {
				b.WriteRune('ς')
			} else {
				b.WriteRune('σ')
			}
			continue
		}
		b.WriteString(strings.ToLower(string(r)))
	}
	return b.String()
}

func caseIgnorable(r rune) bool {
	return unicode.In(r, unicode.Mn, unicode.Me, unicode.Cf, unicode.Lm, unicode.Sk) || r == '\'' || r == '.' || r == ':' || r == '·' || r == '\u2019'
}

func cased(r rune) bool { return unicode.IsUpper(r) || unicode.IsLower(r) || unicode.IsTitle(r) }

func finalSigma(rs []rune, i int) bool {
	before := false
	for j := i - 1; j >= 0; j-- {
		if caseIgnorable(rs[j]) {
			continue
		}
		before = cased(rs[j])
		break
	}
	if !before {
		return false
	}
	for j := i + 1; j < len(rs); j++ {
		if caseIgnorable(rs[j]) {
			continue
		}
		return !cased(rs[j])
	}
	return true
}

func whoFold(s string) string { return jsLower(norm.NFKC.String(s)) }

// whoMatch is how well a name answers what was typed: 0 its start, 1 a word's, 2 inside, -1 not at all.
func whoMatch(name, query string) int {
	q := whoFold(jsTrim(query))
	if q == "" {
		return 0
	}
	n := whoFold(name)
	at := strings.Index(n, q)
	if at < 0 {
		return -1
	}
	if at == 0 {
		return 0
	}
	words := strings.FieldsFunc(n, func(r rune) bool { return isJSSpace(r) || r == '·' || r == '_' || r == '-' || r == '/' })
	for _, w := range words {
		if strings.HasPrefix(w, q) {
			return 1
		}
	}
	return 2
}

// whoFilter is the rows that answer, best first, their order kept among equals.
func whoFilter[T any](rows []T, query string, nameOf func(T) string) []T {
	type scored struct {
		row   T
		score int
	}
	var hits []scored
	for _, r := range rows {
		if s := whoMatch(nameOf(r), query); s >= 0 {
			hits = append(hits, scored{r, s})
		}
	}
	slices.SortStableFunc(hits, func(a, b scored) int { return a.score - b.score })
	out := make([]T, len(hits))
	for i, h := range hits {
		out[i] = h.row
	}
	return out
}

func agentKey(id string) string    { return "agent:" + id }
func newKey(harness string) string { return "new:" + harness }

// whoRow is one agent as the picker draws it (WhoRow).
type whoRow struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	Preset         string  `json:"preset"`
	Orch           bool    `json:"orch"`
	Status         string  `json:"status"`
	LastActivityAt float64 `json:"lastActivityAt"`
}

func whoKeys(waiting, recent []whoRow, harnesses []string) []string {
	keys := []string{}
	for _, a := range waiting {
		keys = append(keys, agentKey(a.ID))
	}
	for _, a := range recent {
		keys = append(keys, agentKey(a.ID))
	}
	for _, h := range harnesses {
		keys = append(keys, newKey(h))
	}
	return keys
}

// whoStart is where ⏎ points as the list opens: the first row not already in the box.
func whoStart(keys []string, current string) string {
	for _, k := range keys {
		if k != current {
			return k
		}
	}
	if len(keys) > 0 {
		return keys[0]
	}
	return ""
}

// whoStep is one row on, round from the ends; from nowhere ↓ is the first and ↑ the last.
func whoStep(keys []string, active string, delta int) string {
	if len(keys) == 0 {
		return ""
	}
	at := -1
	if active != "" {
		at = slices.Index(keys, active)
	}
	if at < 0 {
		if delta > 0 {
			return keys[0]
		}
		return keys[len(keys)-1]
	}
	return keys[(at+delta+len(keys))%len(keys)]
}

// revealAt is the least scroll that shows [start, start+size) in a view `view` long.
func revealAt(scroll, view, start, size float64) float64 {
	if start < scroll {
		return start
	}
	if start+size > scroll+view {
		return start + size - view
	}
	return scroll
}

// latestUser is, of an item's owners, the one with the latest activity.
func latestUser(owners []string, rows []whoRow) string {
	best, at := "", 0.0
	for _, id := range owners {
		i := slices.IndexFunc(rows, func(r whoRow) bool { return r.ID == id })
		if i < 0 {
			continue
		}
		if best == "" || rows[i].LastActivityAt > at {
			best, at = id, rows[i].LastActivityAt
		}
	}
	return best
}

// pickerRows is who waits on you, then the most recently active (item-user.ts · pickerRows).
func pickerRows(rows []whoRow, current string, first []string, recent int, query string) (waiting, rest []whoRow) {
	typed := jsTrim(query) != ""
	hits := rows
	if typed {
		hits = whoFilter(rows, query, func(r whoRow) string { return r.Name })
	}
	waiting, rest = []whoRow{}, []whoRow{}
	for _, r := range hits {
		if r.Status == "waiting" {
			waiting = append(waiting, r)
		} else {
			rest = append(rest, r)
		}
	}
	if typed {
		return waiting, rest
	}
	rank := func(r whoRow) int {
		if slices.Contains(first, r.ID) {
			return 1
		}
		return 0
	}
	sorted := slices.Clone(rest)
	slices.SortStableFunc(sorted, func(a, b whoRow) int {
		if d := rank(b) - rank(a); d != 0 {
			return d
		}
		switch {
		case b.LastActivityAt > a.LastActivityAt:
			return 1
		case b.LastActivityAt < a.LastActivityAt:
			return -1
		}
		return 0
	})
	top := sorted[:min(recent, len(sorted))]
	i := slices.IndexFunc(sorted, func(r whoRow) bool { return r.ID == current && current != "" })
	if i >= 0 && !slices.ContainsFunc(top, func(r whoRow) bool { return r.ID == sorted[i].ID }) {
		out := slices.Clone(top[:min(len(top), max(0, recent-1))])
		return waiting, append(out, sorted[i])
	}
	return waiting, slices.Clone(top)
}

// usersInView is the agents that used the items in view: an item's own users in its full view,
// every item's at the artifacts stop, nobody anywhere else.
func usersInView(dir string, v float64, full, item string, artifacts []promptArtifact) []string {
	if full == "item" {
		for _, a := range artifacts {
			if a.ID == item {
				return slices.Clone(a.Owners)
			}
		}
		return []string{}
	}
	if dir != "items" || full != "" || v < -0.5 {
		return []string{}
	}
	out := []string{}
	for _, a := range artifacts {
		for _, o := range a.Owners {
			if !slices.Contains(out, o) {
				out = append(out, o)
			}
		}
	}
	return out
}

// promptArtifact is a note or a browser of the workspace, with the agents wired to it.
type promptArtifact struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Kind   string   `json:"kind"`
	Owners []string `json:"owners"`
}
