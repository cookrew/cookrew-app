package app

import (
	"math/rand/v2"
	"strings"
	"testing"
)

// The "@…" / "#…" being typed and what it could become, against the TS (artifact-refs.ts ·
// pendingName, suggestionsFor): the list the console's box shows over the words.
func TestPromptPendingNameMatchesRenderer(t *testing.T) {
	r := &promptRand{rand.New(rand.NewPCG(7, 7))}
	names := []string{"Docs", "docs site", "Notes", "İz", "笔记", "🚀 Board", "Rev", "Reviewer", "Re", " ", "ΣΟΦΙΑ", "release-checklist", "Release notes", "Planner", "plan b"}
	bits := []string{"@", "#", " @", " #", "@re", "#do", " @Re", "@rev", "#笔", "@ΣΟ", "@İ", "fix ", "the ", "a@", "x#", "\t", " ", "do", "s", "e", "🚀", " b", "看一下@", "好#", "（@", "mail@", "，"}
	pick := func() []string {
		out := []string{}
		for j := r.IntN(6); j > 0; j-- {
			out = append(out, names[r.IntN(len(names))])
		}
		return out
	}
	var cases []promptCase
	for i := 0; i < 3000; i++ {
		var b strings.Builder
		for j := r.IntN(5); j >= 0; j-- {
			b.WriteString(bits[r.IntN(len(bits))])
		}
		cases = append(cases, promptCase{"pending", []any{b.String(), pick(), pick()}})
	}
	runPromptOracle(t, cases, func(c promptCase) any {
		var text string
		var ats, hashes []string
		argsAs(t, c, &text, &ats, &hashes)
		pend := pendingName(text, ats, hashes)
		if pend == nil {
			return nil
		}
		list := ats
		if pend.sigil == "#" {
			list = hashes
		}
		return map[string]any{"sigil": pend.sigil, "start": pend.start, "query": pend.query, "options": append([]int{}, suggestionsFor(pend.query, list, 6)...)}
	})
}

// "#Name", "@Name" and the attached item against the TS (artifact-refs.ts, prompt-target.ts, prompt-words.ts).
func TestPromptRefsMatchRenderer(t *testing.T) {
	r := &promptRand{rand.New(rand.NewPCG(6, 6))}
	names := []string{"Docs", "docs site", "Notes", "İz", "笔记", "🚀 Board", "a\"b", "it's", "$HOME", "Rev", "Reviewer", "Re", " ", "ΣΟΦΙΑ"}
	glue := []string{" ", ", ", ".", "", "#", "@", "\t", "x", ")", "，", "看", "。", "（", "a@b"}
	var cases []promptCase
	for i := 0; i < 2000; i++ {
		var arts []promptArtifact
		for j := r.IntN(4); j > 0; j-- {
			arts = append(arts, promptArtifact{ID: "n" + string(rune('0'+j)), Name: names[r.IntN(len(names))], Kind: []string{"note", "browser"}[r.IntN(2)], Owners: []string{}})
		}
		if arts == nil {
			arts = []promptArtifact{}
		}
		agents := []map[string]string{}
		for j := r.IntN(4); j > 0; j-- {
			agents = append(agents, map[string]string{"id": "a" + string(rune('0'+j)), "name": names[r.IntN(len(names))]})
		}
		var b strings.Builder
		if r.IntN(3) == 0 {
			b.WriteString([]string{"@", "  @", "#"}[r.IntN(3)])
		}
		for j := r.IntN(6); j >= 0; j-- {
			b.WriteString(names[r.IntN(len(names))])
			b.WriteString(glue[r.IntN(len(glue))])
			if r.IntN(2) == 0 {
				b.WriteString([]string{"#", "@", " #", " @", "do it ", "继续 "}[r.IntN(6)])
			}
		}
		cases = append(cases, promptCase{"refs", []any{b.String(), arts, agents, []string{"", "a1", "a2"}[r.IntN(3)], []string{"", "n1", "n2"}[r.IntN(3)]}})
	}
	runPromptOracle(t, cases, func(c promptCase) any {
		var text, to, item string
		var arts []promptArtifact
		var agents []whoRow
		argsAs(t, c, &text, &arts, &agents, &to, &item)
		out, refs := saidAs(text, to, arts, agents)
		ids := [][]any{}
		for _, ref := range refs {
			ids = append(ids, []any{ref.id, ref.start, ref.end})
		}
		var it *promptArtifact
		for i := range arts {
			if arts[i].ID == item {
				it = &arts[i]
				break
			}
		}
		var mention any
		if m := mentionTarget(text, agents); m != nil {
			mention = map[string]string{"id": m.ID, "text": m.Text}
		}
		return map[string]any{"said": out, "ids": ids, "withItem": withItemRef(text, it, arts), "mention": mention}
	})
}
