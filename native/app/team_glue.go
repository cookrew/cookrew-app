package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Where the M12 sheets are drawn and opened from: one overlay call in
// view.go, the More menu's rows (header.go), OPEN HERE on an artifact's page.

func (s *Store) teamSheetsView(c *ui.Context, k Ink, w, h float32) {
	t := &s.teams
	switch {
	case t.fork != nil:
		s.teamForkSheet(c, k, w, h)
	case t.save != nil:
		s.teamSaveSheet(c, k, w, h)
	case t.imp != nil:
		s.importSheetView(c, k, w, h)
	case t.device != nil:
		s.newDeviceView(c, k, w, h)
	case t.files != nil:
		s.filesView(c, k, w, h)
	case t.artifact != nil:
		s.artifactView(c, k, w, h, t.artifact, func() { s.teams.artifact = nil })
	}
	if t.toast != "" {
		s.teamToastView(c, k, w, h)
	}
}

func (s *Store) teamMoreRows(c *ui.Context, k Ink) {
	if _, ok := s.src.(source.Teams); ok && s.Workspace != nil {
		s.moreItem(c, k, "fork", tsw("RosterPanel.tsx", "FORK TEAM"), false, true, func() { s.openTeamFork(nil) }, nil)
		s.moreItem(c, k, "plus", tsw("RosterPanel.tsx", "SAVE TEAM"), false, true, func() { s.openTeamSave(nil) }, nil)
	}
	if _, ok := s.src.(source.Serve); ok {
		s.moreItem(c, k, "agent", tsw("Dock.tsx", "IMPORT A TEAM"), false, true, func() { s.openImportServed("") }, nil)
	}
	if _, ok := s.src.(source.Artifacts); ok {
		s.moreItem(c, k, "note", tsw("zoom/BarCards.tsx", "Files"), false, true, s.openFiles, nil)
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
		ui.Text(c, b.label).Font(Mono).FontSize(10).LetterSpacing(.6).TextColor(k.Ink).Padding(2, 6).Radius(3).Border(1, k.Hair2).
			Label(b.label).OnClick(b.open)
	}
}
