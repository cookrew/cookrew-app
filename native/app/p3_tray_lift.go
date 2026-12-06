package app

import "github.com/egoist/mygo/ui"

// p3TrayLift is a phone tray chip's lift (global-prompt.css · THE TRAY FLOATS:
// filter: drop-shadow(0 1px 2px rgba(40,30,15,.16)) drop-shadow(0 3px 8px
// rgba(40,30,15,.1))). A drop-shadow's blur is the Gaussian's standard
// deviation, twice what a box-shadow's blur of the same length spreads, so
// MyGo's box Shadow takes 4 and 16.
func p3TrayLift(k Ink, e ui.Element) ui.Element {
	return e.Shadow(0, 1, 4, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.16))).Shadow(0, 3, 16, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1)))
}
