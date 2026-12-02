package app

import (
	"strings"
	"sync"

	"github.com/egoist/mygo/ui"
)

// p2SortKeyOf is agent-rows.ts · sortKeyOf: an agent in a turn (thinking,
// waiting) sorts by when that turn began, any other by its last update.
func p2SortKeyOf(a Activity) float64 {
	if (a.Phase == "thinking" || a.Phase == "waiting") && a.TurnStartedAt != nil {
		return *a.TurnStartedAt
	}
	return a.UpdatedAt
}

// p2GlyphFaces caches p2GlyphFace by harness.
var (
	p2GlyphMu    sync.Mutex
	p2GlyphFaces = map[string]*Face{}
)

// p2GlyphFace is a harness's mark with no disc under it, as a new agent's
// row draws it (prompt-face.css · .pf-who-row.new .ink-own > g:not(.ink-glyph)
// { display: none }): the face's first group (the disc) is dropped and the
// glyph beside it kept. Nil when the harness has no ink mark.
func p2GlyphFace(harness string) *Face {
	avatarsOnce.Do(loadAvatars)
	p2GlyphMu.Lock()
	defer p2GlyphMu.Unlock()
	if f, ok := p2GlyphFaces[harness]; ok {
		return f
	}
	src, ok := avatars.SVG[harness+"/idle/crew"]
	if !ok {
		return nil
	}
	var f *Face
	if cut, ok := p2DropFirstGroup(src); ok {
		f = &Face{SVG: ui.MustParseSVG([]byte(cut))}
	}
	p2GlyphFaces[harness] = f
	return f
}

// p2DropFirstGroup removes the first child <g> of the svg's own first <g> (the disc).
func p2DropFirstGroup(src string) (string, bool) {
	outer := strings.Index(src, "<g>")
	if outer < 0 {
		return "", false
	}
	start := strings.Index(src[outer+3:], "<g")
	if start < 0 {
		return "", false
	}
	start += outer + 3
	depth := 0
	for i := start; i < len(src); {
		switch {
		case strings.HasPrefix(src[i:], "<g>") || strings.HasPrefix(src[i:], "<g "):
			depth++
		case strings.HasPrefix(src[i:], "</g>"):
			depth--
			if depth == 0 {
				return src[:start] + src[i+4:], true
			}
		}
		i++
	}
	return "", false
}
