package app

import "github.com/egoist/mygo/ui"

// Where the M12 sheets are drawn and opened from: one overlay call in
// view.go; they open from the board's selection (board_select.go), the import
// request (entries.go), the menu's Files (more_menu.go) and a far machine's file
// handed to a real browser (open_external_plan.go).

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
