package app

import (
	"image"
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
			p4Draw(t, s, settle, tc.name, tc.card)
		})
	}
}
