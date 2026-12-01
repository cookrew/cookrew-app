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

// TerminalSessionNotice.tsx alone: ref-p7-shots.mjs · oldLogin's numbers.
func TestP7ParityOldLogin(t *testing.T) {
	s := p7Desk(t)
	pid, started, login := 4242.0, 1796000000000.0, 1796030000000.0
	s.shell.session = &source.TerminalSession{Stale: true, ServerPid: &pid, ServerStartedAt: &started, LoginAt: &login}
	p7Shot(t, "old-login", s, image.Rect(816, 52, 1172, 252), 4.5, .06)
}
