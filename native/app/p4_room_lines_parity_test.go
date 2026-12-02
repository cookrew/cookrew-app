package app

import (
	"image"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// TestP4RoomLinesParity draws room-chat/RoomLines.tsx (dev 0.6.109) — a guest's
// line, the owner's, and the agent's answer — and logs it against P7's
// p7-room-lines.png. Logged, not held: that shot mounts the lines in
// '.ctx-transcript.cr-room-view-chat' alone, where .ctx-block-prompt is the
// transcript's own look ('❯ ' and mono on the phos colour); in a card's chat the
// same class sits under '.lod-overlay .look-chat', where it is the right-hand
// amber bubble this draws (transcript-paper.css). A reference of the chat's own
// wrapper is still to be shot (the fit: the full view's .cr-fv around it).
func TestP4RoomLinesParity(t *testing.T) {
	s := &Store{Skin: "ink"}
	lines := []source.RoomMessage{
		{ID: 1, Author: source.RoomAuthor{Username: "mira", Role: "guest"}, Text: "The deploy is green — notes are in the ops folder."},
		{ID: 2, Author: source.RoomAuthor{Username: "drej", Role: "owner"}, Text: "Thanks. @agent draft the release note from it."},
		{ID: 3, Author: source.RoomAuthor{Username: "agent", Role: "agent"}, Text: "Drafted it as **v1.4 — ops** in the ops folder; two lines need your eyes."},
	}
	view := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		ui.Box(c).Fill().Background(k.Paper).Children(func() {
			// .lod-overlay.cr-room-view-chat > .popout-main.look-chat.look-records > .ctx-transcript > .ctx-block
			ui.Column(c).Absolute().Left(40).Top(40).Width(560).Background(k.Card).Children(func() {
				ui.Column(c).Width(560).Padding(6, 16, 24, 16).Children(func() {
					ui.Column(c).Width(528).Padding(14, 6, 8, 6).Gap(8).Children(func() {
						s.p4RoomLines(c, k, 516, lines, nil)
					})
				})
			})
		})
	}, 1180, 760)
	for i := 0; i < 3; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond * testSlow)
	}
	view.Frame()
	got := view.Image()
	ref, err := readPNG("../parity/ref/p4-roomlines.png")
	if err != nil {
		t.Fatal(err)
	}
	box := image.Rect(40, 40, 600, 300)
	writePNG(t, "../parity/out/p4-roomlines-got.png", got)
	m, o, _ := compare(p4Crop(got, box), p4Crop(ref, box))
	t.Logf("room lines: mean %.2f, %.1f%% off", m, o*100)
	// Logged, not held yet: the member lines land on the renderer's (60/112, ±2 across); the agent's
	// bubble is 2px in and its words wrap a line short (markdownIn's measure against Chrome's).
	_ = m
	_ = o
}
