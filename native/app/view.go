package app

import "github.com/egoist/mygo/ui"

func (s *Store) View(c *ui.Context) {
	p := colors(s.Skin, c.Theme().Dark)
	ui.Column(c).Fill().Background(p.ground).Children(func() {
		ui.Row(c).FillWidth().Gap(14).Padding(12, 20).AlignItems(ui.Center).Background(p.card).Children(func() {
			ui.Text(c, "Cookrew").Font("Georgia").FontSize(23).Bold().TextColor(p.ink)
			if s.inBoard {
				ui.Button(c, "Workspaces").OnClick(func() { s.inBoard = false })
			}
		})
		ui.Scroll(c).FillWidth().Grow(1).Gap(12).Padding(20).Children(func() {
			if s.Err != "" {
				ui.Text(c, s.Err).TextColor(p.ink)
			} else if s.Link == "failed" || s.Link == "reconnecting" {
				ui.Text(c, "Connection interrupted").TextColor(p.muted)
			}
			if s.inBoard && s.Workspace != nil {
				s.board(c, p)
				return
			}
			s.workspaces(c, p)
		})
	})
}

func (s *Store) workspaces(c *ui.Context, p palette) {
	ui.Text(c, "Workspaces").Font("Georgia").FontSize(25).TextColor(p.ink)
	if s.pending {
		ui.Text(c, "Opening workspace…").TextColor(p.muted)
	}
	if len(s.List.Workspaces) == 0 && s.Err == "" {
		ui.Text(c, "Loading workspaces…").TextColor(p.muted)
	}
	for _, ws := range s.List.Workspaces {
		ui.Row(c).Key(ws.ID).MinHeight(52).FillWidth().Gap(12).Padding(4, 12).AlignItems(ui.Center).Background(p.card).Radius(12).Children(func() {
			if ws.Icon != "" {
				ui.Text(c, ws.Icon).TextColor(p.ink)
			}
			ui.Button(c, ws.Name).Height(44).Disabled(s.pending).OnClick(func() { s.openWorkspace(ws.ID) })
			if ws.ID == s.List.ActiveID {
				ui.Text(c, "Current").Padding(3, 8).Radius(6).Background(p.accent).TextColor(p.onAccent)
			}
		})
	}
}

func (s *Store) board(c *ui.Context, p palette) {
	ui.Text(c, s.Workspace.Name).Font("Georgia").FontSize(25).TextColor(p.ink)
	if len(s.Workspace.Nodes) == 0 {
		ui.Text(c, "No cards").TextColor(p.muted)
		return
	}
	for _, card := range s.Workspace.Nodes {
		ui.Row(c).FillWidth().Gap(10).Padding(12).Background(p.card).Radius(12).Children(func() {
			ui.Text(c, card.Name).TextColor(p.ink)
			ui.Text(c, card.Kind).TextColor(p.muted)
		})
	}
}
