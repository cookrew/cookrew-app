package app

import "github.com/egoist/mygo/ui"

// The stage's terminal box (stage/StageTerminal.tsx, stage.css · .cr-stage-wait):
// only the loaded workspace's agents open here. One from another workspace (a
// board row, a jump before its workspace has switched in) says so in the box
// until that workspace is loaded.

var p6NotHere = tsw("stage/StageTerminal.tsx", "That agent is not in this workspace. Switch to its workspace to open it.")

// p6Local is StageTerminal's local: the agent is a terminal on the loaded
// canvas. With no canvas read yet there is nothing to tell, and it opens.
func (s *Store) p6Local(id string) bool {
	if s.Workspace == nil {
		return true
	}
	for _, n := range s.Workspace.Nodes {
		if n.ID == id && n.Kind == "terminal" {
			return true
		}
	}
	return false
}

// p6StageWait is .cr-stage-wait: the words centred in the box, the pixel face
// (--font-pixel, which the skin sets to the mono) at 10, 0.1em apart, in
// capitals, muted.
func p6StageWait(c *ui.Context, k Ink, words string, w, h float32) {
	ui.Column(c).Size(w, h).AlignItems(ui.Center).Justify(ui.Center).Label("Stage wait").Children(func() {
		ui.Text(c, Caps(words)).Font(Mono).FontSize(10).LetterSpacing(1).
			TextColor(k.Muted).Wrap().TextAlign(ui.Center).MaxWidth(w)
	})
}
