package app

import (
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

// console.cookrew.dev/invite (ConsoleInvite.tsx) against the renderer's own page
// (ref-fixture/console.html?scene=invite-*, shot by ref-p8.mjs): opening, signed
// out, the room to join, one already in, and the link that opens nothing.
func TestP5ConsoleInviteParity(t *testing.T) {
	room := p4RoomView{ID: "r1", Account: "drej", Workspace: "Ops", Owner: "drej"}
	cases := []struct {
		name   string
		state  p5InviteState
		signed bool
		crop   image.Rectangle
	}{
		{"invite-loading", p5InviteState{kind: "loading"}, false, image.Rect(330, 330, 860, 416)},
		{"invite-out", p5InviteState{kind: "signed-out"}, false, image.Rect(330, 230, 860, 521)},
		{"invite-preview", p5InviteState{kind: "preview", room: room, expires: 1.79e12}, true, image.Rect(330, 253, 860, 475)},
		{"invite-already", p5InviteState{kind: "already", room: p4RoomView{ID: "r2", Account: "mira", Workspace: "Docs Site", Owner: "mira"}, expires: 1.79e12}, true, image.Rect(330, 253, 860, 475)},
		{"invite-expired", p5InviteState{kind: "expired"}, true, image.Rect(330, 290, 860, 449)},
		{"invite-failed", p5InviteState{kind: "failed", line: p5InviteLimited}, true, image.Rect(330, 290, 860, 449)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			// The console's ink, as its pages draw it before any skin is read.
			k := InkOf(skinFrom(""), skinNight(skinFrom(""), true, false))
			state, signed := c.state, c.signed
			draw := func(ctx *ui.Context) {
				p5InviteView(ctx, k, state, signed, false, "", 1.79e12,
					func() {}, func() {}, func() {}, func() {}, func() {})
			}
			ui.Render(draw, 1180, 760, 1)
			got := ui.Render(draw, 1180, 760, 1)
			compareShot(t, c.name, got, c.crop, 4.5, 0.06)
		})
	}
}
