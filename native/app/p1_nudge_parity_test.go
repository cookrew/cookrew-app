package app

import (
	"image"
	"testing"
)

// The launch nudge over the canvas: no AI account, past the first task, settled.
func TestP1ParityAccountNudge(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	s.first = &firstRun{stage: "closed"}
	s.routing = &routing{read: true, available: true, state: &RouteState{Status: "absent"}}
	s.nudge.settled = true
	settle()
	// The whole pill (281–899 × 612–664) and its shadow.
	p5Shot(t, "acctnudge", s, 1180, 760, image.Rect(266, 596, 914, 692), 4.5, 0.06)
}
