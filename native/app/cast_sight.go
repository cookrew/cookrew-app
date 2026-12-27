package app

import "sync"

// A VIEW NOBODY CAN SEE ASKS FOR NO PICTURES. A live view keeps its line while its window is
// covered or minimized, its tab is behind another, or the phone is in a pocket; the machine is
// told (t:"visibility"), and neither captures nor encodes for it until it is seen again
// (cast-viewer.ts · seen, pixel-instance.ts · viewerHidden). A card that is not drawn at all has
// no line to tell on: its stream was ended (artifact_pane.go · castSweep).
//
// Two things say so. A window, or a browser's page, tells its content (Context.WindowHidden);
// a phone's app is told by the system as it leaves the front (CastsInSight).

type castSight struct {
	window bool // the window shows nothing of itself
	open   bool // the line can be told
	told   bool // the machine was last told it is hidden
}

// castsSeen is every open view, and whether the app itself is away from the front.
var castsSeen struct {
	sync.Mutex
	away bool
	open map[*castView]bool
}

// CastsInSight is the phone's app coming to the front, or leaving it. From any goroutine.
func CastsInSight(front bool) {
	castsSeen.Lock()
	defer castsSeen.Unlock()
	castsSeen.away = !front
	for v := range castsSeen.open {
		v.tellSight()
	}
}

// sightOpen is a line just opened: the machine takes its viewer to be looking until told.
func (v *castView) sightOpen() {
	castsSeen.Lock()
	defer castsSeen.Unlock()
	if castsSeen.open == nil {
		castsSeen.open = map[*castView]bool{}
	}
	castsSeen.open[v] = true
	v.sight.open, v.sight.told = true, false
	v.tellSight()
}

func (v *castView) sightGone() {
	castsSeen.Lock()
	defer castsSeen.Unlock()
	delete(castsSeen.open, v)
	v.sight.open = false
}

// windowHidden is what the window says of itself, as the view is built.
func (v *castView) windowHidden(hidden bool) {
	castsSeen.Lock()
	defer castsSeen.Unlock()
	v.sight.window = hidden
	v.tellSight()
}

// unseen is whether the machine was told nobody looks.
func (v *castView) unseen() bool {
	castsSeen.Lock()
	defer castsSeen.Unlock()
	return v.sight.told
}

// tellSight tells the machine when it changed. castsSeen is held.
func (v *castView) tellSight() {
	hidden := v.sight.window || castsSeen.away
	if !v.sight.open || v.line == nil || hidden == v.sight.told {
		return
	}
	v.sight.told = hidden
	v.line.Send(map[string]any{"t": "visibility", "hidden": hidden})
}
