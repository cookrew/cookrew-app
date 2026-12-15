package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Where the M12 sheets are drawn and opened from: one overlay call in
// view.go; they open from the board's selection (board_select.go), the import
// request (entries.go) and OPEN HERE / Files on an artifact's page.

func (s *Store) teamSheetsView(c *ui.Context, k Ink, w, h float32) {
	t := &s.teams
	switch {
	case t.fork != nil:
		s.teamForkSheet(c, k, w, h)
	case t.save != nil:
		s.teamSaveSheet(c, k, w, h)
	case t.imp != nil:
		s.importSheetView(c, k, w, h)
	case t.device != nil && !agentsDockOn:
		s.newDeviceView(c, k, w, h)
	case t.device != nil:
		s.openRoomDevice() // the dock's ＋ ROOM page holds it (dock_room.go)
	case t.files != nil:
		s.filesView(c, k, w, h)
	case t.artifact != nil:
		s.artifactView(c, k, w, h, t.artifact, func() { s.teams.artifact = nil })
	}
	if t.toast != "" {
		s.teamToastView(c, k, w, h)
	}
}

// artifactOpenHere is BarCards.tsx's OPEN HERE and Files, where the device draws the artifact itself.
func (s *Store) artifactOpenHere(c *ui.Context, k Ink, id, name string) {
	if _, ok := s.src.(source.Artifacts); !ok {
		return
	}
	for _, b := range []struct {
		label string
		open  func()
	}{{tsw("zoom/BarCards.tsx", "OPEN HERE"), func() { s.openArtifact(id, name) }}, {tsw("zoom/BarCards.tsx", "Files"), s.openFiles}} {
		button := ui.Text(c, b.label).Font(k.mono()).FontSize(10).LetterSpacing(k.track(.6)).TextColor(k.Ink).Padding(2, 6).Radius(k.R(3)).Border(1, k.Hair2).
			Role(ui.RoleButton).Focusable().Label(b.label).OnClick(b.open)
		if k.VI != nil && button.Hovered() {
			button.Background(k.Paper2)
		}
		k.focusMarks(button, button.Focused())
	}
}
