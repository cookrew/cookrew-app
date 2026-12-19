package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ── TeamSaveBar.tsx: a private save of the workspace's cards as a team ──

type teamSave struct {
	name    string
	ids     []string
	saving  bool
	refused string
}

func (s *Store) saveTeam(t *teamSave) {
	teams, _ := s.src.(source.Teams)
	name := jsTrim(t.name)
	if teams == nil || t.saving || name == "" {
		return
	}
	t.saving = true
	later(s, time.Minute, func(ctx context.Context) (struct{}, error) { return struct{}{}, teams.TeamSave(ctx, name, t.ids) },
		func(_ struct{}, err error) {
			t.saving = false
			if err != nil {
				t.refused = wordsOf(err)
				return
			}
			if s.teams.save == t {
				s.teams.save = nil
			}
			s.teamToast(tsw("RosterPanel.tsx", "Saved team ") + name + tsw("RosterPanel.tsx", ". New workspace now offers it under FROM TEMPLATE."))
		})
}

// teamToast shows a sentence for five seconds (.roster-toast).
func (s *Store) teamToast(text string) {
	s.teams.toast = text
	time.AfterFunc(5*time.Second, func() {
		s.update(func() {
			if s.teams.toast == text {
				s.teams.toast = ""
			}
		})
	})
}

func (s *Store) teamSaveSheet(c *ui.Context, k Ink, w, h float32) {
	const file = "TeamSaveBar.tsx"
	t := s.teams.save
	cancel := func() { s.teams.save = nil }
	sheetShell(c, k, w, h, 420, "Save team", cancel, func(inner float32) {
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			if sheetInput(c, k, "team-save-name", "Team name", tsw(file, "Team name"), &t.name).AutoFocus().Grow(1).MinWidth(0).Submitted() {
				s.saveTeam(t)
			}
			workspaceSheetButton(c, k, tsw(file, "CANCEL"), false, false, cancel)
			workspaceSheetButton(c, k, tsw(file, "SAVE TEAM"), true, t.saving || jsTrim(t.name) == "", func() { s.saveTeam(t) })
		})
		if t.refused != "" {
			sheetLine(c, k, t.refused, inner, k.Wait)
		}
	})
}

func (s *Store) teamToastView(c *ui.Context, k Ink, w, h float32) {
	toastBG, toastInk, toastEdge := k.Ink, k.Card, ui.Color{}
	if k.machineBar() {
		toastBG, toastInk, toastEdge = k.Card, k.Ink, k.Rule
	}
	ui.Text(c, s.teams.toast).Font(Sans).FontSize(12).TextColor(toastInk).Padding(8, 12).Background(toastBG).Border(1, toastEdge).Radius(k.R(4)).
		Absolute().Bottom(80).Left(max(12, w/2-220)).MaxWidth(440).Wrap().ZIndex(120)
}

// ── TeamGraphThumb.tsx: a team's shape as dots — dark square an agent,
// amber circle a note, framed square a browser — cables dashed between.
// A tap names an element and lights its cables. ──

type graphThumb struct{ hot string }

var thumbs = map[string]*graphThumb{}
