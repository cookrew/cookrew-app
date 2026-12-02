package app

import "github.com/egoist/mygo/ui"

// A PRESS IS READ AT THE ID IT HIT. MyGo hit-tests a press against the frame
// drawn and hands its click to the element the next pass builds with that id;
// an element's id is its parent's and its place among its siblings (a key set
// with Context.Key before it is built aside — Element.Key after Children keys
// the element alone, not what it holds). So a sibling that comes or goes on
// its own between the press and that pass — a toast ageing out, a notice
// arriving, a line from a read that failed — moves every element after it,
// and the press clicks nothing (press_across_frames_test.go).
//
// steadyGap holds the place of such an element on the frames it is not drawn:
// absolute, empty and blind to the pointer, it takes no room, no gap, no
// paint and no press, and the siblings after it keep their ids. Where an
// element of a parent's children appears by itself, its else is steadyGap.
func steadyGap(c *ui.Context) {
	ui.Box(c).Absolute().Size(0, 0).HitTest(p6NoHit)
}
