package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// DoorMovedNotice.tsx: the doors ref-p7-shots.mjs · doors names (change them
// together), the first's take-back refused.
func TestP7ParityDoorMoved(t *testing.T) {
	s := p7Desk(t)
	s.shell.doors = []source.MovedDoor{
		{Slug: "review-desk", Team: "Review Desk", By: "Studio Mini"},
		{Slug: "night-shift", Team: "Night Shift", By: "Ada’s MacBook"},
	}
	s.shell.doorFailed = "review-desk"
	p7Shot(t, "door-moved", s, image.Rect(856, 52, 1172, 282), 4.5, .06)
}
