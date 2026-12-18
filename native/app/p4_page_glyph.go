package app

import (
	"github.com/egoist/mygo/ui"
)

var p4PageGlyphCache = map[ui.Color]*ui.SVG{}

// p4CntNumLift is what the crew head's counts take beyond the layout: MyGo's
// line box sets the numbers a pixel low against the glyphs beside them.
const p4CntNumLift = -1
