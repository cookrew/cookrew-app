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

// CHANGES on the shared device (sandbox-share/SandboxChangesPanel.tsx), its
// review read: ref-p3-shots.mjs · sandbox-changes.
func TestP3ParitySandboxChanges(t *testing.T) {
	s := shellParityStore(t)
	s.ctx = context.Background()
	s.openWorkspaceWall()
	review := p3JSON[shareReview](t, `{"reviewId":"rv-1","baseChanged":true,"cut":false,
		"files":[{"path":"src/notes.md","adds":12,"dels":3},{"path":"src/release/check.ts","adds":4,"dels":0},{"path":"assets/logo.png","adds":null,"dels":null}],
		"text":"diff --git a/src/notes.md b/src/notes.md\n--- a/src/notes.md\n+++ b/src/notes.md\n@@ -1,3 +1,4 @@\n # Release notes\n-Draft\n+Ready for review\n+Links checked: 12 of 12\n"}`)
	night := sandboxDevice{ID: "box-2", Name: "Night Box", Online: true}
	s.m13.share = &sandboxShare{workspaceID: "demo-ws-1796031256500-1", name: "Docs Site", devicesState: "ready",
		devices: []sandboxDevice{night}, review: &shareChanges{device: night, state: "ready", review: &review}}
	p3Shot(t, "sandbox-changes", s, image.Rect(200, 237, 980, 572), 4.5, .06)
}
