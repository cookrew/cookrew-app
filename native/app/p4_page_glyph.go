package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

var p4PageGlyphCache = map[ui.Color]*ui.SVG{}

// p4CntNumLift is what the crew head's counts take beyond the layout: MyGo's
// line box sets the numbers a pixel low against the glyphs beside them.
const p4CntNumLift = -1

// p4PageGlyph is page-parts.tsx · PAGE_GLYPH: a window's pane and its bar,
// stroked as .zv-glyph does.
func p4PageGlyph(col ui.Color) *ui.SVG {
	p4NoteGlyphMu.Lock()
	defer p4NoteGlyphMu.Unlock()
	if g, ok := p4PageGlyphCache[col]; ok {
		return g
	}
	hex := fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B)
	g := ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><g fill="none" stroke="` + hex +
		`" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"><rect x="1" y="1.5" width="10" height="9" rx="1.2"/><path d="M1 4h10"/></g></svg>`))
	p4PageGlyphCache[col] = g
	return g
}
