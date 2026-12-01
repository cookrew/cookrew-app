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
