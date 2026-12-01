package app

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

const forkTSX = "TeamForkPicker.tsx"

var kindIcon = map[string]string{"terminal": "agent", "note": "note", "browser": "browser"}

// dateLabel is toLocaleString([], {month: 'short', day, hour: '2-digit', minute: '2-digit'}) in en-US.
func dateLabel(ms float64) string { return time.UnixMilli(int64(ms)).Format("Jan 2, 03:04 PM") }

// teamForkSheet is TeamForkPicker.tsx.
func (s *Store) teamForkSheet(c *ui.Context, k Ink, w, h float32) {
	f := s.teams.fork
	closeIt := func() { s.teams.fork = nil }
	sheetShell(c, k, w, h, 620, "Fork team", closeIt, func(inner float32) {
		sheetHead(c, k, "fork", tsw(forkTSX, "FORK TEAM"), closeIt)
		ui.Scroll(c).FillWidth().MaxHeight(h - 220).Children(func() {
			ui.Column(c).FillWidth().Gap(10).Children(func() {
				if f.apiMissing {
					sheetLine(c, k, tsw(forkTSX, "TEAM API UNAVAILABLE — the picker previews the fork spec; forking is disabled until the")+
						" "+tsw(forkTSX, "app exposes the team API."), inner, k.Wait)
				}
				if len(f.teams) > 0 {
					s.forkSourceRow(c, k, f)
				}
				if f.source == "" {
					for i := range f.nodes {
						s.forkNodeRow(c, k, f, &f.nodes[i], inner)
					}
				} else {
					sheetLine(c, k, savedSummary(f), inner, k.Ink)
				}
				s.forkDirsBlock(c, k, f, inner)
				if f.problem != "" {
					sheetLine(c, k, f.problem, inner, k.Wait)
				}
				if n := f.incompleteAssembly(); n != nil {
					sheetLine(c, k, tsw(forkTSX, "Pick at least one turn for “")+n.Name+tsw(forkTSX, "” or switch it off ASSEMBLE."), inner, k.Wait)
				}
				ui.Text(c, map[bool]string{false: "▸ ", true: "▾ "}[f.preview]+tsw(forkTSX, "fork spec preview")).Font(Mono).FontSize(10).
					TextColor(k.Muted).Label("fork spec preview").OnClick(func() { f.preview = !f.preview })
				if f.preview {
					spec, _ := json.MarshalIndent(f.spec(), "", "  ")
					ui.Text(c, string(spec)).Font(Mono).FontSize(10).TextColor(k.InkSoft).Wrap().Width(inner).Padding(8).Background(k.Paper).Radius(3)
				}
			})
		})
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			if sheetInput(c, k, "fork-name", "Fork name", f.wsName+" fork", &f.forkName).Grow(1).MinWidth(0).Submitted() {
				s.runTeamFork(f)
			}
			workspaceSheetButton(c, k, tsw(forkTSX, "CANCEL"), false, false, closeIt)
			label := tsw(forkTSX, "FORK TEAM")
			if f.busy {
				label = tsw(forkTSX, "FORKING…")
			}
			workspaceSheetButton(c, k, label, true, f.busy || f.incompleteAssembly() != nil || f.nothingIncluded(), func() { s.runTeamFork(f) })
		})
	})
}

// savedSummary is .tf-saved-summary.
func savedSummary(f *teamFork) string {
	line := tsw(forkTSX, "Forks the saved snapshot") + " " + f.source
	for _, t := range f.teams {
		if t.Name == f.source {
			line += fmt.Sprintf(" (%d agents, %d nodes, saved %s)", t.TerminalCount, t.NodeCount, dateLabel(t.SavedAt))
		}
	}
	return line + tsw(forkTSX, "— every agent at its saved latest checkpoint. The live canvas stays untouched.")
}

func (s *Store) forkSourceRow(c *ui.Context, k Ink, f *teamFork) {
	ui.Row(c).FillWidth().Gap(6).Wrap().AlignItems(ui.Center).Children(func() {
		sheetLabel(c, k, tsw(forkTSX, "SOURCE"))
		teamChip(c, k, tsw(forkTSX, "LIVE CANVAS"), f.source == "", false, func() { f.source = "" })
		for _, team := range f.teams {
			teamChip(c, k, team.Name, f.source == team.Name, false, func() { f.source = team.Name })
			for _, served := range f.served {
				if served.TemplateID == team.Name {
					teamChip(c, k, fmt.Sprintf("%s%d", tsw(forkTSX, "TAKING CALLS · "), f.sessions[served.ServiceID]), true, false, nil)
					break
				}
			}
		}
	})
}

func (s *Store) forkNodeRow(c *ui.Context, k Ink, f *teamFork, n *Card, inner float32) {
	id, on := n.ID, f.included[n.ID]
	terminal := n.Kind == "terminal"
	role := resolveRoleOption(n.Role, f.roles)
	choice := f.choiceOf(id)
	row := ui.Column(c).FillWidth().Gap(6).Padding(6, 8).Border(1, k.Hair2).Radius(3).Key("fork-row-" + id)
	if !on {
		row.Opacity(.5)
	}
	row.Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			tick := map[bool]string{true: "Leave behind", false: "Include in fork"}[on]
			ui.Box(c).Size(18, 18).Radius(3).Border(1, k.Rule).Background(map[bool]ui.Color{true: k.Gold, false: k.Paper}[on]).
				AlignItems(ui.Center).Justify(ui.Center).Label(tick + " " + n.Name).OnClick(func() { f.included[id] = !f.included[id] }).Children(func() {
				if on {
					CrGlyph(c, "check", k.OnGold, 12)
				}
			})
			icon := kindIcon[n.Kind]
			if icon == "" {
				icon = "dot"
			}
			CrGlyph(c, icon, k.InkSoft, 14)
			ui.Text(c, n.Name).Font(Sans).FontSize(13).TextColor(k.Ink).Grow(1).SingleLine()
			if terminal {
				open := f.expanded[id]
				ui.Row(c).Height(24).Padding(0, 8).Gap(4).AlignItems(ui.Center).Radius(12).Border(1, k.Rule).
					Background(map[bool]ui.Color{true: k.Gold, false: k.Paper}[choice.Mode == "role"]).
					Label("Choose the checkpoint this agent forks from").Disabled(!on).OnClick(func() { s.toggleForkRow(f, id) }).Children(func() {
					if choice.Mode == "role" && role != "" {
						RoleAvatar(c, k, role, 14)
					}
					ui.Text(c, modeChipLabel(choice, role)).Font(Mono).FontSize(10).TextColor(k.Ink).SingleLine()
					CrGlyph(c, map[bool]string{true: "caret-down", false: "caret-right"}[open], k.Ink, 10)
				})
				if len(f.forkDirs) > 1 {
					cwd := n.Cwd
					if cwd == "" {
						cwd = f.forkDirs[0]
					}
					teamChip(c, k, dirLabel(f.targetDirOf(id, cwd)), f.pickDir == id, !on, func() {
						f.pickDir = map[bool]string{true: "", false: id}[f.pickDir == id]
					})
				}
			}
		})
		if terminal && on && f.pickDir == id && len(f.forkDirs) > 1 {
			ui.Row(c).FillWidth().Gap(6).Wrap().Label("Working directory for the forked agent").Children(func() {
				for _, d := range f.forkDirs {
					teamChip(c, k, dirLabel(d), false, false, func() { f.targetDirs[id] = d; f.pickDir = "" })
				}
			})
		}
		if terminal && on && f.expanded[id] {
			s.turnChooser(c, k, f, id, role, inner-16)
		}
	})
}

// turnChooser is TeamTurnChooser.tsx.
func (s *Store) turnChooser(c *ui.Context, k Ink, f *teamFork, id, role string, inner float32) {
	const file = "TeamTurnChooser.tsx"
	choice := f.choiceOf(id)
	ui.Row(c).FillWidth().Gap(6).Wrap().Children(func() {
		for _, mode := range chooserModes(role) {
			label := modeLabel[mode]
			if mode == "role" {
				label += " · " + Caps(role)
			}
			teamChip(c, k, label, choice.Mode == mode, false, func() { f.choices[id] = setMode(choice, mode) })
		}
	})
	records := f.turns[id]
	switch {
	case choice.Mode == "role":
		sheetLine(c, k, tsw(file, "Boots fresh with the role prompt — no checkpoint history carries over."), inner, k.Muted)
	case records == nil:
		sheetLine(c, k, tsw(file, "Loading checkpoints…"), inner, k.Muted)
	case len(*records) == 0:
		sheetLine(c, k, tsw(file, "No checkpoints yet — the fork boots fresh."), inner, k.Muted)
	default:
		effective := effectiveIndex(*records, choice.Mode)
		for _, r := range *records {
			s.turnRow(c, k, f, id, choice, r, effective, inner)
		}
	}
}

func (s *Store) turnRow(c *ui.Context, k Ink, f *teamFork, id string, choice terminalChoice, r source.TurnRecord, effective int, inner float32) {
	selected := r.Index == effective
	if choice.Mode == "assembled" {
		selected = false
		for _, i := range choice.TurnIndexes {
			selected = selected || i == r.Index
		}
	}
	index := r.Index
	row := ui.Row(c).FillWidth().Gap(8).Padding(3, 4).AlignItems(ui.Center).Radius(3).Label(fmt.Sprintf("T%d", index)).
		Disabled(choice.Mode != "assembled").OnClick(func() { f.choices[id] = toggleTurn(choice, index) })
	if selected {
		row.Background(k.GoldSoft)
	}
	row.Children(func() {
		ui.Box(c).Size(14, 14).Radius(2).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			if selected {
				CrGlyph(c, "check", k.Ink, 10)
			}
		})
		ui.Text(c, fmt.Sprintf("T%d", index)).Font(Mono).FontSize(10).TextColor(k.Muted)
		ui.Text(c, conclusion(r)).Font(Sans).FontSize(12).TextColor(k.Ink).Grow(1).SingleLine().Width(inner - 60)
	})
}
