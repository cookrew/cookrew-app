package app

import (
	"context"
	"image"
	"testing"
)

// SHARE INTO SANDBOX… over the wall (sandbox-share/SandboxShareSheet.tsx).
// Data: ref-p3-shots.mjs · sandbox-share — two sandbox devices, the online one
// already shared from here.
func TestP3ParitySandboxShare(t *testing.T) {
	s := shellParityStore(t)
	s.ctx = context.Background()
	s.openWorkspaceWall()
	s.m13.share = &sandboxShare{workspaceID: "demo-ws-1796031256500-1", name: "Docs Site", devicesState: "ready",
		devices: []sandboxDevice{{ID: "box-1", Name: "Cloud sandbox"}, {ID: "box-2", Name: "Night Box", Online: true}},
		records: []shareRecord{{DeviceID: "box-2", Slug: "release-room", Dir: "/work/release-room", SharedAt: 1}}}
	p3Shot(t, "sandbox-share", s, image.Rect(400, 268, 780, 541), 4.5, .06)
}
