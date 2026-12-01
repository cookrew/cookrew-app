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
	bg := k.Paper
	if on {
		bg = k.Gold
	}
	ui.Box(c).Size(16, 16).Background(bg).Border(1.5, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		if on {
			ui.Text(c, "✓").Font(Mono).FontSize(9).TextColor(k.Ink)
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
	ui.Row(c).FillWidth().Padding(7, 9).Gap(8).AlignItems(ui.Center).Background(k.Paper2).Border(1.5, k.Rule).Key("board-edit-bar").Children(func() {
		ui.Text(c, fmt.Sprintf("%d", n)+tsw("RosterPanel.tsx", " SELECTED")).Font(Mono).FontSize(8.5).LetterSpacing(.5).TextColor(k.Muted).NoWrap()
		ui.Box(c).Grow(1)
		boardSmallButton(c, k, tsw("RosterPanel.tsx", "SAVE TEAM"), false, n == 0 || !teams, func() {
			s.openTeamSave(slices.Clone(b.pick.picked))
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
	bg, fg := k.Card, k.Ink
	if pressed {
		bg, fg = k.Gold, k.Ink
	}
	b := ui.Box(c).Height(24).Padding(0, 9).Radius(3).Border(1.5, k.Rule).Background(bg).AlignItems(ui.Center).Justify(ui.Center).
		Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(9).FontWeight(700).LetterSpacing(.6).TextColor(fg).NoWrap()
	})
	if disabled {
		b.Opacity(.45)
	} else {
		b.OnClick(click)
	}
	return b
}

// boardBehindSheet: the selection's SAVE TEAM or FORK TEAM sheet is up. The
// renderer draws them inside the panel; here they are the shared sheets, so
// the board steps out of their way and keeps its pick for when they close.
func (s *Store) boardBehindSheet() bool {
	return s.board != nil && s.board.pick.editing && (s.teams.save != nil || s.teams.fork != nil)
}
