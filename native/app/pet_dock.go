package app

import (
	"math"
	"strings"
)

// THE TROOPS ATTACH TO THE FULL VIEW (pets/pet-dock.ts), the card grows out of
// its face (pet-morph.ts) and where the stage ends (stage-floor.ts): the
// geometry, as numbers. Checked against the renderer: pet_oracle_test.go.

// stripPage is one page of the strip's row: the next size faces, how many are behind, and whether it is the last.
func stripPage(total, size, page int) (start, end, rest int, last bool) {
	per := max(1, size)
	pages := max(1, int(math.Ceil(float64(total)/float64(per))))
	start = (((page % pages) + pages) % pages) * per
	end = min(total, start+per)
	return start, end, total - end, end >= total
}

// ── pet-morph.ts ──

// ── the item's face (ItemPets.tsx · itemFaceOf, stage-select.ts) ──

// petHostPath is stage-select.ts · hostPath: "https://example.com/a/b?q#f" → "example.com/a/b".
func petHostPath(raw string) string {
	u, ok := petURL(raw)
	if !ok {
		return raw
	}
	if u.path == "/" {
		return u.host()
	}
	return u.host() + u.path
}

// noteFirstLine is stage-select.ts · firstLine: a note's first line worth reading.
func noteFirstLine(text string) string {
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimLeft(raw, "#")
		if len(line) < len(raw) {
			line = strings.TrimLeftFunc(line, petIsSpace)
		}
		line = strings.Map(func(r rune) rune {
			if strings.ContainsRune("*_`>", r) {
				return -1
			}
			return r
		}, line)
		if line = jsTrim(line); line != "" {
			return line
		}
	}
	return ""
}

// petIsSpace is \s, as a rune test.
func petIsSpace(r rune) bool { return jsTrim(string(r)) == "" }
