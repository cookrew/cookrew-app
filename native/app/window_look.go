package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// WindowLook is what the window itself is made of for a skin: whether the system's material
// shows behind it, and the opaque colour under it until the content paints. Only Glass draws
// through the window; every other skin gets a fully opaque background in its own paper, day
// and night (light-dark lets the system pick without another call), so no wall can show in a
// frame, a rounded corner or a resize.
type WindowLook struct {
	Material   bool
	Background string
	Day, Night ui.Color
}

// WindowLookFor is the one decision the window's material and its fallback colour come from.
// main calls it at launch (from the skin kept on disk) and on every skin change.
func WindowLookFor(skin string) WindowLook {
	id := skinFrom(skin)
	if SkinIsGlass(id) {
		return WindowLook{Material: true, Background: "transparent"}
	}
	day, night := skinSwatchOf(id, false).Paper, skinSwatchOf(id, true).Paper
	return WindowLook{
		Background: fmt.Sprintf("light-dark(%s, %s)", day, night),
		Day:        ParseColor(day),
		Night:      ParseColor(night),
	}
}
