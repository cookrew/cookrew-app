package app

import (
	"image"
	"math"
	"testing"
	"time"
)

// TestP4BarAgentParity is the bar's agent card (zoom/BarCards.tsx ·
// BarAgentCard), opened from the agent's face in the bar at the artifacts
// stop: Checker, done, as the crew's plate (baragent), and Planner, waiting on
// its menu, as BarWaitCard (barwait), and Editor of another workspace as
// BarAwayCard (baraway) — each at its own rect in
// parity/ref/p4-<name>.png (ref-p4.mjs · barAgentScene).
func TestP4BarAgentParity(t *testing.T) {
	for _, tc := range []struct {
		name, id string
		face     rect // the renderer's face in the bar, in the stage
		card     image.Rectangle
	}{
		{"baragent", "rr-checker", rect{712.3125, 655 - HeaderH, 24, 24}, image.Rect(529, 294, 893, 636)},
		{"barwait", "rr-planner", rect{684.3125, 655 - HeaderH, 24, 24}, image.Rect(526, 413, 866, 637)},
		{"baraway", "ds-editor", rect{737.40625, 709 - HeaderH, 24, 24}, image.Rect(609, 527, 889, 690)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, settle := p2Store(t)
			s.goStop(StopArtifacts)
			s.m17BarOpen("agent", tc.id, tc.name == "baraway", tc.face, true)
			s.m17.bar.at = time.Now().Add(time.Hour)
			// The renderer drew this scene with the box over the bar: a card of this
			// workspace's agent stood on the box, 8 + a bar's height higher. Natively
			// the card keeps the bar (dock.go · barCardPins) and stands on the face
			// or the bar: the same card, that much lower.
			dy := 0
			if tc.name != "baraway" {
				stageH := 760.0 - HeaderH
				was := math.Min(tc.face.Y, stageH-dockH-dockBottom-8-dockH)
				now := math.Min(tc.face.Y, s.m17BarFloor(stageH, 1180))
				dy = int(math.Round(now - was))
			}
			p4DrawShifted(t, s, settle, tc.name, tc.card, dy)
		})
	}
}
