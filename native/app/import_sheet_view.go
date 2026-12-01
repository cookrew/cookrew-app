package app

import (
	"fmt"
	"time"

	"github.com/egoist/mygo/ui"
)

// importRow is .isv-team: a name, a meta line, and a note when it cannot be placed.
func importRow(c *ui.Context, k Ink, key, name, meta, off string, disabled bool, click func()) {
	row := ui.Column(c).FillWidth().Gap(2).Padding(7, 9).Radius(3).Border(1, k.Hair2).Background(k.Paper).Key(key).Label(name).
		Disabled(disabled).OnClick(click)
	if disabled {
		row.Opacity(.55)
	}
	row.Children(func() {
		ui.Text(c, name).Font(Sans).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine()
		ui.Text(c, meta).Font(Mono).FontSize(10).TextColor(k.Muted).SingleLine()
		if off != "" {
			ui.Text(c, off).Font(Mono).FontSize(10).TextColor(k.Wait)
		}
	})
}

func (s *Store) importSheetView(c *ui.Context, k Ink, w, h float32) {
	m := s.teams.imp
	if m.gate != nil {
		s.gateSheet(c, k, w, h, m.gate)
		return
	}
	sheetShell(c, k, w, h, 460, tsw(importTSX, "Import a served team"), s.closeImport, func(inner float32) {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Text(c, tsw(importTSX, "Import a team")).Font(Serif).FontSize(18).TextColor(k.Ink).Grow(1)
			ui.Text(c, "✕").Font(Sans).FontSize(14).TextColor(k.Muted).Label("Close").OnClick(s.closeImport)
		})
		sheetLine(c, k, tsw(importTSX, "Paste the address whoever runs it gave you."), inner, k.Muted)
		field := sheetInput(c, k, "import-link", tsw(importTSX, "Served team address"), tsw(importTSX, "192.168.1.20:8639/research-crew"), &m.link).
			AutoFocus().FillWidth()
		if field.Changed() {
			m.preview = nil
		}
		if field.Submitted() {
			if m.preview != nil {
				s.importTeam(m)
			} else {
				s.importLookUp(m)
			}
		}
		if m.problem != "" {
			sheetLine(c, k, m.problem, inner, k.Wait)
		}
		ui.Scroll(c).FillWidth().MaxHeight(h - 300).Children(func() {
			ui.Column(c).FillWidth().Gap(6).Children(func() { s.importShelvesView(c, k, m, inner) })
		})
		if f := m.preview; f != nil {
			ui.Column(c).FillWidth().Gap(4).Padding(10).Border(1, k.Rule).Radius(3).Label("Team preview").Children(func() {
				ui.Text(c, f.Name).Font(Sans).FontSize(14).FontWeight(600).TextColor(k.Ink)
				price := tsw(importTSX, "Free — the card signs you in when it boots")
				if f.Access == "paid" {
					price = f.price() + tsw(importTSX, " USD · a seat — the next step shows the terms")
				}
				sheetLine(c, k, price, inner-20, k.Muted)
				sheetLine(c, k, fmt.Sprintf("%s%s%s%d%s", tsw(importTSX, "You talk to "), f.Door, tsw(importTSX, " — it runs the other "), max(f.Agents-1, 0), " on the owner's side."), inner-20, k.Muted)
			})
		}
		ui.Row(c).FillWidth().Gap(6).Children(func() {
			workspaceSheetButton(c, k, tsw(importTSX, "Cancel"), false, false, s.closeImport)
			if f := m.preview; f != nil {
				label := tsw(importTSX, "IMPORT — PLACE THE ORCH CARD")
				switch {
				case m.busy:
					label = tsw(importTSX, "PLACING…")
				case f.Access == "paid":
					label = tsw(importTSX, "CONTINUE — REVIEW THE TERMS")
				}
				workspaceSheetButton(c, k, label, true, m.busy, func() { s.importTeam(m) }).Grow(1)
			} else {
				label := tsw(importTSX, "LOOK UP")
				if m.busy {
					label = tsw(importTSX, "LOOKING…")
				}
				workspaceSheetButton(c, k, label, true, m.busy || jsTrim(m.link) == "", func() { s.importLookUp(m) }).Grow(1)
			}
		})
	})
}

func (s *Store) importShelvesView(c *ui.Context, k Ink, m *importSheet, inner float32) {
	if m.preview == nil && m.account == nil && len(m.shelves.Yours) > 0 {
		sheetLine(c, k, tsw(importTSX, "Yours · saved here, only you see them"), inner, k.Muted)
		for _, team := range m.shelves.Yours {
			name := team.Name
			importRow(c, k, "yours-"+name, name, yoursLine(team), "", m.busy, func() { s.importPlaceSaved(m, name) })
		}
	}
	now := float64(time.Now().UnixMilli())
	if m.preview == nil && m.account == nil && len(m.shelves.Held) > 0 {
		sheetLine(c, k, tsw(importTSX, "Seats you hold · bought or granted, paid once"), inner, k.Muted)
		for _, row := range m.shelves.Held {
			open := heldState(row, now) == "open"
			team := row.Seat.Team
			importRow(c, k, "held-"+row.Seat.ID, team, importHeldLine(row, now), "", m.busy || !open, func() {
				if open {
					s.importChoose(m, team)
				}
			})
		}
	}
	if a := m.account; a != nil && len(a.teams) > 0 {
		word := map[bool]string{true: "team", false: "teams"}[len(a.teams) == 1]
		sheetLine(c, k, fmt.Sprintf("@%s is serving %d %s. Pick one.", a.handle, len(a.teams), word), inner, k.Muted)
		for _, t := range a.teams {
			price := tsw(importTSX, "free")
			if t.Access == "paid" && t.PriceUSD != nil {
				price = *t.PriceUSD + " USD"
			}
			meta := fmt.Sprintf("%s · %d agent%s · %s", t.Door, t.Agents, map[bool]string{true: "", false: "s"}[t.Agents == 1], price)
			off := ""
			if !t.Live {
				off = tsw(importTSX, "offline right now")
			}
			link := t.Link
			importRow(c, k, "browsed-"+link, t.Title, meta, off, m.busy || !t.Live, func() { s.importChoose(m, link) })
		}
	}
}
