package app

import (
	"fmt"
	"slices"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// RosterPanel.tsx's selection mode, in the board's popover (BoardSearch.tsx):
// SELECT turns the rows into ticks and puts the team acts at the foot — SAVE
// TEAM and FORK TEAM, on the picked cards. The popover draws no COPY/CUT: they
// stage for the canvas's paste and the canvas is retired
// (RosterPanel.tsx · `!popover && typeof cookrew().teamClipSet === 'function'`).
// The pick is the panel's own (BoardSearch passes no shared one), so closing
// the board drops it.

type boardPick struct {
	editing bool
	picked  []string // in the order picked: the save's ids, as [...picked]
}

func (p *boardPick) has(id string) bool { return slices.Contains(p.picked, id) }

func (p *boardPick) toggle(id string) {
	if i := slices.Index(p.picked, id); i >= 0 {
		p.picked = slices.Delete(p.picked, i, i+1)
		return
	}
	p.picked = append(p.picked, id)
}

// boardClipRefusal is RosterPanel.tsx · toggle's refusal: the clipboard stages
// from the active canvas only, so a row of another workspace says where it
// lives instead of ticking. active "" is the renderer's null (nothing loaded).
func boardClipRefusal(active, rowWorkspace, name, workspaceName string) string {
	if active != "" && rowWorkspace != active {
		return tsw("RosterPanel.tsx", "“") + name + tsw("RosterPanel.tsx", "” lives in ") + workspaceName + tsw("RosterPanel.tsx", " — switch there to clip it")
	}
	return ""
}

// boardSelectButton is the head's SELECT / DONE (RosterPanel.tsx, the popover's tf-head).
func (s *Store) boardSelectButton(c *ui.Context, k Ink, b *boardPanel) {
	label := tsw("RosterPanel.tsx", "SELECT")
	if b.pick.editing {
		label = tsw("RosterPanel.tsx", "DONE")
	}
	boardSmallButton(c, k, label, b.pick.editing, false, func() { b.pick.editing = !b.pick.editing }).Key("board-select")
}

// boardPickAgent is an agent row's press while selecting.
func (s *Store) boardPickAgent(b *boardPanel, r boardRow) {
	if say := boardClipRefusal(s.List.ActiveID, r.workspace, r.name, r.workspaceName); say != "" {
		b.message = say
		return
	}
	b.message = ""
	b.pick.toggle(r.id)
}

// boardTick is AgentRow's .ags-tick: 16 square, amber when on.
func boardTick(c *ui.Context, k Ink, on bool) {
	bg := k.Card
	if on {
		bg = k.Gold
	}
	// align-self: center in the row; the ink's 1px rule.
	ui.Box(c).Size(16, 16).Background(bg).InsetShadow(0, 0, 0, 1, k.Rule).AlignSelf(ui.Center).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		if on {
			ui.Text(c, "✓").Font(k.mono()).FontSize(9).TextColor(k.Ink)
		}
	})
}

// boardEditBar is the .roster-edit-bar: the count, then SAVE TEAM and FORK TEAM.
func (s *Store) boardEditBar(c *ui.Context, k Ink, b *boardPanel) {
	if !b.pick.editing {
		return
	}
	n := len(b.pick.picked)
	_, teams := s.src.(source.Teams)
	// 36 high on the paper's third tone, the ink's 1px rule (inset, so the CSS padding + 1).
	ui.Row(c).FillWidth().Height(36).Padding(8, 10).Gap(8).AlignItems(ui.Center).Background(k.Paper3).InsetShadow(0, 0, 0, 1, k.Rule).Key("board-edit-bar").Children(func() {
		ui.Text(c, fmt.Sprintf("%d", n)+tsw("RosterPanel.tsx", " SELECTED")).Font(k.mono()).FontSize(8.5).LetterSpacing(k.track(.51)).TextColor(k.Muted).NoWrap()
		ui.Box(c).Grow(1)
		boardSmallButton(c, k, tsw("RosterPanel.tsx", "SAVE TEAM"), false, n == 0 || !teams, func() {
			if b.p7.save == nil {
				b.p7.save = &teamSave{ids: slices.Clone(b.pick.picked)}
			}
		})
		boardSmallButton(c, k, tsw("RosterPanel.tsx", "FORK TEAM"), false, n == 0 || !teams || s.Workspace == nil, func() {
			seed := map[string]bool{}
			for _, id := range b.pick.picked {
				seed[id] = true
			}
			s.openTeamFork(seed)
		})
	})
}

// boardSmallButton is .cr-btn.sm: 9px mono caps on the card, ink when pressed, faded when disabled.
func boardSmallButton(c *ui.Context, k Ink, label string, pressed, disabled bool, click func()) ui.Element {
	return p7Button(c, k, label, pressed, disabled, click)
}

// boardBehindSheet: the selection's FORK TEAM sheet is up. The renderer draws
// it inside the panel; here it is the shared sheet, so the board steps out of
// its way and keeps its pick for when it closes. SAVE TEAM is the panel's own
// bar (TeamSaveBar, p7_board_panel.go).
func (s *Store) boardBehindSheet() bool {
	return s.board != nil && s.board.pick.editing && s.teams.fork != nil
}
