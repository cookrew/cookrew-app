package app

import (
	"fmt"
	"time"

	"github.com/egoist/mygo/ui"
)

func (s *Store) importSheetView(c *ui.Context, k Ink, w, h float32) {
	m := s.teams.imp
	if m.gate != nil {
		s.gateSheet(c, k, w, h, m.gate)
		return
	}
	gsSheet(c, k, w, h, 420, 110, tsw(importTSX, "Import a served team"), s.closeImport, func(inner float32) {
		gsHead(c, k, tsw(importTSX, "Import a team"), s.closeImport)
		gsSub(c, k, tsw(importTSX, "Paste the address whoever runs it gave you."), inner)
		field := gsInput(c, k, "import-link", tsw(importTSX, "Served team address"), tsw(importTSX, "192.168.1.20:8639/research-crew"), &m.link).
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
			gsPasteError(c, k, m.problem, inner)
		}
		s.importShelvesView(c, k, m, inner)
		if f := m.preview; f != nil {
			ui.Column(c).FillWidth().Margin(10, 0, 0, 0).Gap(4).Padding(9, 11).Border(1, k.Hair2).Label("Team preview").Children(func() {
				ui.Text(c, f.Name).Font(k.mono()).FontSize(11.5).FontWeight(600).LineHeight(1.3).TextColor(k.Ink)
				price := tsw(importTSX, "Free — the card signs you in when it boots")
				if f.Access == "paid" {
					price = f.price() + tsw(importTSX, " USD · a seat — the next step shows the terms")
				}
				ui.Text(c, price).Font(k.mono()).FontSize(10.5).LineHeight(1.3).TextColor(k.Muted).Wrap().Width(inner - 24)
				ui.RichText(c,
					ui.Span{Text: tsw(importTSX, "You talk to ")},
					ui.Span{Text: f.Door, Weight: 700},
					ui.Span{Text: fmt.Sprintf("%s%d%s", tsw(importTSX, " — it runs the other "), max(f.Agents-1, 0), " on the owner's side.")},
				).Font(k.mono()).FontSize(10.5).LineHeight(1.3).TextColor(k.Muted).Wrap().Width(inner - 24)
			})
		}
		gsFoot(c, func() {
			gsButton(c, k, tsw(importTSX, "Cancel"), false, false, s.closeImport)
			if f := m.preview; f != nil {
				label := tsw(importTSX, "IMPORT — PLACE THE ORCH CARD")
				switch {
				case m.busy:
					label = tsw(importTSX, "PLACING…")
				case f.Access == "paid":
					label = tsw(importTSX, "CONTINUE — REVIEW THE TERMS")
				}
				gsButton(c, k, label, true, m.busy, func() { s.importTeam(m) })
			} else {
				label := tsw(importTSX, "LOOK UP")
				if m.busy {
					label = tsw(importTSX, "LOOKING…")
				}
				gsButton(c, k, label, true, m.busy || jsTrim(m.link) == "", func() { s.importLookUp(m) })
			}
		})
	})
}

// gsTeams is .isv-teams: the rows 6 apart, scrolling past its cap.
func gsTeams(c *ui.Context, top, most float32, rows func()) {
	ui.Scroll(c).FillWidth().Margin(top, 0, 0, 0).MaxHeight(most).Children(func() {
		ui.Column(c).FillWidth().Gap(6).Children(rows)
	})
}

func (s *Store) importShelvesView(c *ui.Context, k Ink, m *importSheet, inner float32) {
	if m.preview == nil && m.account == nil && len(m.shelves.Yours) > 0 {
		ui.Column(c).FillWidth().Margin(12, 0, 0, 0).Label("Teams saved on this machine").Children(func() {
			gsShelfTitle(c, k, tsw(importTSX, "Yours · saved here, only you see them"), inner)
			gsTeams(c, 8, 150, func() {
				for _, team := range m.shelves.Yours {
					name := team.Name
					gsTeamRow(c, k, "yours-"+name, name, yoursLine(team), "", m.busy, func() { s.importPlaceSaved(m, name) })
				}
			})
		})
	}
	now := float64(time.Now().UnixMilli())
	if m.preview == nil && m.account == nil && len(m.shelves.Held) > 0 {
		ui.Column(c).FillWidth().Margin(12, 0, 0, 0).Label("Seats you hold at other people's teams").Children(func() {
			gsShelfTitle(c, k, tsw(importTSX, "Seats you hold · bought or granted, paid once"), inner)
			gsTeams(c, 8, 150, func() {
				for _, row := range m.shelves.Held {
					open := heldState(row, now) == "open"
					team := row.Seat.Team
					gsTeamRow(c, k, "held-"+row.Seat.ID, team, importHeldLine(row, now), "", m.busy || !open, func() {
						if open {
							s.importChoose(m, team)
						}
					})
				}
			})
		})
	}
	if a := m.account; a != nil && len(a.teams) > 0 {
		word := map[bool]string{true: "team", false: "teams"}[len(a.teams) == 1]
		ui.Column(c).FillWidth().Label("Teams @" + a.handle + " is serving").Children(func() {
			gsSub(c, k, fmt.Sprintf("@%s is serving %d %s. Pick one.", a.handle, len(a.teams), word), inner)
			gsTeams(c, 8, 260, func() {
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
					gsTeamRow(c, k, "browsed-"+link, t.Title, meta, off, m.busy || !t.Live, func() { s.importChoose(m, link) })
				}
			})
		})
	}
}
