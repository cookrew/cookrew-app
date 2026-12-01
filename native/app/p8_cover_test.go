package app

import (
	"math/rand/v2"
	"strings"
	"testing"
)

// fullscreen.ts · withCover against the TS (parity/oracle/m17.mjs).
func TestWithCoverMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(9, 9))
	parts := []string{"width=device-width", "initial-scale=1", "viewport-fit=contain", "VIEWPORT-FIT = auto", " ", "", "\u00a0maximum-scale=1\u3000", "user-scalable=no", "viewport-fitx=1", "\t"}
	var qs []m17Q
	for i := 0; i < 800; i++ {
		var ps []string
		for n := r.IntN(5); n > 0; n-- {
			ps = append(ps, parts[r.IntN(len(parts))])
		}
		content := strings.Join(ps, []string{",", ", ", " ,"}[r.IntN(3)])
		qs = append(qs, m17Q{fn: "withCover", q: map[string]any{"content": content}, got: func() any { return withCover(content) }})
	}
	runM17Oracle(t, qs)
}
