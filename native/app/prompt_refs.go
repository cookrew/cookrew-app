package app

import (
	"regexp"
	"slices"
	"strings"
)

// Names among the words (prompt/artifact-refs.ts, prompt-target.ts ·
// mentionTarget, prompt-words.ts · withItemRef): "#Name" is a note or a
// browser of the workspace, sent as the command that reaches it; "@Name" a
// teammate, sent as `cookrew ask`; a draft that starts "@Name" goes to that
// agent. JavaScript's offsets are UTF-16 units: so are these. Checked against
// the TS (prompt_oracle_test.go).

type nameRef struct {
	start, end int // UTF-16 offsets
	name, kind string
	id         string
}

func endsName(u u16, at int) bool {
	if at >= len(u) {
		return true
	}
	r := rune(u[at])
	return isJSSpace(r) || strings.ContainsRune(",.;:!?)]}'\"", r)
}

// nameRefs finds sigil+name where a name starts after white space (or at the start), longest names first.
func nameRefs(text string, sigil uint16, names []nameRef) []nameRef {
	items := slices.Clone(names)
	items = slices.DeleteFunc(items, func(n nameRef) bool { return jsTrim(n.name) == "" })
	slices.SortStableFunc(items, func(a, b nameRef) int { return u16len(b.name) - u16len(a.name) })
	u := u16Of(text)
	var out []nameRef
	for i := 0; i < len(u); i++ {
		if u[i] != sigil || (i > 0 && !isJSSpace(rune(u[i-1]))) {
			continue
		}
		for _, it := range items {
			n := u16len(it.name)
			if jsLower(u.slice(i+1, i+1+n)) == jsLower(it.name) && endsName(u, i+1+n) {
				it.start, it.end = i, i+1+n
				out = append(out, it)
				i += n
				break
			}
		}
	}
	return out
}

func artifactRefs(text string, arts []promptArtifact) []nameRef {
	names := make([]nameRef, len(arts))
	for i, a := range arts {
		names[i] = nameRef{name: a.Name, kind: a.Kind, id: a.ID}
	}
	return nameRefs(text, '#', names)
}

func agentRefs(text string, rows []whoRow, except string) []nameRef {
	var names []nameRef
	for _, r := range rows {
		if r.ID != except {
			names = append(names, nameRef{name: r.Name, kind: "ask", id: r.ID})
		}
	}
	return nameRefs(text, '@', names)
}

var plainShellName = regexp.MustCompile("^[^\"$`\\\\!]*$")

func shellName(name string) string {
	if plainShellName.MatchString(name) {
		return `"` + name + `"`
	}
	return "'" + strings.ReplaceAll(name, "'", `'\''`) + "'"
}

// expandRefs says each ref as the command that reaches it.
func expandRefs(text string, refs []nameRef) string {
	spans := slices.Clone(refs)
	slices.SortStableFunc(spans, func(a, b nameRef) int { return a.start - b.start })
	u := u16Of(text)
	var b strings.Builder
	at := 0
	for _, sp := range spans {
		if sp.start < at {
			continue
		}
		b.WriteString(u.slice(at, sp.start) + "cookrew " + sp.kind + " " + shellName(sp.name))
		at = sp.end
	}
	b.WriteString(u.slice(at, len(u)))
	return b.String()
}

// saidAs is the words as sent to `to`: each "#Name" and each teammate's "@Name" said as its command.
func saidAs(words, to string, arts []promptArtifact, rows []whoRow) (string, []nameRef) {
	refs := artifactRefs(words, arts)
	return expandRefs(words, append(slices.Clone(refs), agentRefs(words, rows, to)...)), refs
}

// withItemRef puts the attached item ahead of the words, unless they name it already.
func withItemRef(text string, item *promptArtifact, arts []promptArtifact) string {
	if item == nil || jsTrim(text) == "" {
		return text
	}
	for _, r := range artifactRefs(text, arts) {
		if r.id == item.ID {
			return text
		}
	}
	return "#" + item.Name + ": " + text
}

// pendingRef is the "@…" or "#…" being typed at the words' end (artifact-refs.ts · Pending).
type pendingRef struct {
	sigil string // "@" or "#"
	start int    // where the sigil is, in UTF-16 units
	query string
}

// pendingName is the "@…" or "#…" at the end of the words while it is still on its way to a
// name: some name could still become it and none is it yet (artifact-refs.ts · pendingName).
func pendingName(text string, ats, hashes []string) *pendingRef {
	u := u16Of(text)
	for i := len(u) - 1; i >= 0; i-- {
		if u[i] != '@' && u[i] != '#' {
			continue
		}
		if i > 0 && !isJSSpace(rune(u[i-1])) {
			continue
		}
		query := u.slice(i+1, len(u))
		q := jsLower(query)
		list := ats
		if u[i] == '#' {
			list = hashes
		}
		if slices.ContainsFunc(list, func(n string) bool { return jsLower(n) == q }) {
			return nil
		}
		if len(suggestionsFor(query, list, 1)) > 0 {
			return &pendingRef{sigil: string(rune(u[i])), start: i, query: query}
		}
		// "#ro" may still be inside a longer reference further left: keep looking.
	}
	return nil
}

// suggestionsFor is which names a pending name could become, by index: those that start with it,
// then (one word typed) those that contain it, max at most (artifact-refs.ts · suggestionsFor).
func suggestionsFor(query string, names []string, max int) []int {
	q := jsLower(query)
	var out []int
	for i, n := range names {
		if strings.HasPrefix(jsLower(n), q) {
			out = append(out, i)
		}
	}
	if q != "" && !strings.ContainsFunc(q, isJSSpace) {
		starts := slices.Clone(out)
		for i, n := range names {
			if !slices.Contains(starts, i) && strings.Contains(jsLower(n), q) {
				out = append(out, i)
			}
		}
	}
	return out[:min(max, len(out))]
}

// mentionTarget is "@Name the rest": the agent named and the rest of the words.
func mentionTarget(text string, rows []whoRow) *promptMention {
	raw := strings.TrimLeftFunc(text, isJSSpace)
	if !strings.HasPrefix(raw, "@") {
		return nil
	}
	body := u16Of(raw[1:])
	sorted := slices.Clone(rows)
	slices.SortStableFunc(sorted, func(a, b whoRow) int { return u16len(b.Name) - u16len(a.Name) })
	for _, a := range sorted {
		name := jsTrim(a.Name)
		n := u16len(name)
		if name == "" || jsLower(body.slice(0, n)) != jsLower(name) {
			continue
		}
		if n < len(body) && !isJSSpace(rune(body[n])) {
			continue
		}
		return &promptMention{a.ID, jsTrim(body.slice(n, len(body)))}
	}
	return nil
}

// mentionIn is the agent the words are for: "@Name the rest" at their start (mentionTarget), else
// the first "@Name" further on that stands as a word of its own, after a space or a line's start
// (owner 12-18: 「@agent 不顶用了」 — "…出问题了 @手机端看板显示 <screenshot>" went to the pile, not
// the agent). The rest is the words without that @Name. Only a box that speaks to no agent yet
// reads an @ further on: in an agent's box, "ask @B about it" is words for that agent.
func mentionIn(text, to string, rows []whoRow) *promptMention {
	if m := mentionTarget(text, rows); m != nil || to != "" {
		return m
	}
	u := u16Of(text)
	for i := 1; i < len(u); i++ {
		if u[i] != '@' || !isJSSpace(rune(u[i-1])) {
			continue
		}
		m := mentionTarget(u.slice(i, len(u)), rows)
		if m == nil {
			continue
		}
		before := strings.TrimRightFunc(u.slice(0, i), isJSSpace)
		rest := before
		if m.Text != "" {
			rest += " " + m.Text
		}
		return &promptMention{m.ID, jsTrim(rest)}
	}
	return nil
}
