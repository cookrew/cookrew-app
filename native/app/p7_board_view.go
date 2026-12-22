package app

import (
	"fmt"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// RosterPanel.tsx in its popover (BoardSearch.tsx): the box on the bar grown
// to 320, and under it the panel — BOARD with its count and SELECT, the facet
// chips, the rows (AgentRow, NoteRow, BrowserRow), the edit bar and the save.

// p7BoardState is what RosterPanel holds that the board panel did not.
type p7BoardState struct {
	filter    p7Filter
	filterFor string // the workspace the filter opened on: a switch resets it
	set       bool
	hot       bool   // the facet row in full: a chip has focus
	kind      string // the kind a search shows; "" is all
	showQuiet bool
	refocus   bool      // '/' while the box has lost its focus: give it back (BoardSearch.tsx · isBoardKey)
	save      *teamSave // TeamSaveBar, under the edit bar
}

// p7SearchRight is where the bar's box sits from the right (Header: the account before ⋯).
func (s *Store) p7SearchRight() float32 {
	if _, ok := s.src.(source.AccountReader); ok {
		return 90
	}
	return 54
}

// p7BoardBox is BoardSearch's box while open: 320 wide, the ink's edge, its clear.
// At a phone's width 320 would run off the left edge over the magnifier, so the
// box takes the bar from its left inset to the magnifier's right edge instead.
func (s *Store) p7BoardBox(c *ui.Context, k Ink, b *boardPanel, w float32) {
	box := ui.Row(c).Absolute()
	if w <= p6NarrowW {
		box.Left(10).Right(s.p6PhoneSearchRight()).Top(10 + (s.headH()-HeaderH)/2).Height(28)
	} else {
		box.Right(s.p7SearchRight()).Top(10).Size(320, 28)
	}
	box.Padding(0, 7, 0, 9).Gap(6).AlignItems(ui.Center).
		Background(k.GlassCard()).Radius(k.R(6)).InsetShadow(0, 0, 0, 1, k.Ink).OnClick(func() {}).Children(func() {
		k.Glyph(c, "search", k.Ink, 14)
		// The ink's placeholder is italic (ink-theme.css · .cr-board-input::placeholder),
		// which an input here cannot set: the words lie under it, the field over them.
		ui.Box(c).Height(26).Grow(1).MinWidth(0).Children(func() {
			if b.query == "" {
				ui.Text(c, "Search agents, browsers, notes…").Font(k.face()).FontSize(14).Italic().TextColor(k.Muted).SingleLine().
					Absolute().Left(0).Top(3).Right(0)
			}
			in := imeTextInputBase(c.Key("board-query"), &b.query).AutoFocus().Label("Search the board").Placeholder("Search agents, browsers, notes…").
				PlaceholderColor(ui.Color{}).CaretColor(k.Ink).Height(26).FillWidth().Font(k.face()).FontSize(14).TextColor(k.Ink)
			if b.p7.refocus {
				b.p7.refocus = false
				in.Focus()
			}
		})
		// On the phone the box hides the magnifier's needs-you count: it stands here.
		if n := s.needsYouHere(); n > 0 && w <= p6NarrowW {
			ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(10).FontWeight(700).LineHeight(1.4).TextColor(k.OnWait).TextAlign(ui.Center).
				Size(14, 14).Shrink(0).Radius(k.R(7)).Background(k.WaitFill).Label(fmt.Sprintf("%d need you", n))
		}
		label := "Close the board"
		if b.query != "" {
			label = "Clear"
		}
		tapFeel(ui.Box(c).Size(20, 20).Radius(k.R(4)).AlignItems(ui.Center).Justify(ui.Center).Label(label).OnClick(func() {
			if b.query != "" {
				b.query = ""
			} else {
				s.closeBoard()
			}
		}), k.Ink, k.R(4)).Children(func() {
			k.CrGlyph(c, "close", k.Muted, 12)
		})
	})
}

// p7Chip is .cr-chip in the ink: 8.5px caps on paper, the violet one on its soft fill.
func p7Chip(c *ui.Context, k Ink, text string, violet bool) ui.Element {
	bg, edge := k.Paper2, k.Rule
	if violet {
		bg, edge = k.VioletSoft, ui.Color{}
	}
	// The CSS border sits outside its 6px padding; the inset edge here takes none, so 7.
	return ui.Box(c).Height(18).Padding(0, 7).Radius(k.R(4)).Background(bg).InsetShadow(0, 0, 0, 1, edge).AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Children(func() {
		ui.Text(c, Caps(text)).Font(Mono).FontSize(8.5).LetterSpacing(.51).TextColor(k.Ink).NoWrap()
	})
}

// p7Button is .cr-btn.sm in the ink: 20 high, 8.5px caps, the rule's edge; primary is gold.
func p7Button(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) ui.Element {
	bg, edge := k.Card, k.Rule
	if primary {
		bg, edge = k.Gold, ui.Color{}
	}
	b := ui.Box(c).Height(20).Padding(0, 9).Radius(k.R(5)).Background(bg).InsetShadow(0, 0, 0, 1, edge).AlignItems(ui.Center).Justify(ui.Center).
		Shrink(0).Label(label).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(8.5).LetterSpacing(.68).TextColor(k.inkOn(primary)).NoWrap()
	})
	return tapButton(b, k.Ink, k.R(5), disabled, click)
}

// p7PhaseColor is the row's rail (.ags-row border-left: --hp, the amber while
// working, the rose while it needs you).
func p7PhaseColor(k Ink, phase string) ui.Color {
	switch phase {
	case "working":
		return k.SealText
	case "waiting":
		return k.Wait
	}
	return k.Moss
}

// p7RowShell is .ags-row: 8/10 in, the hairline under it, the 3px rail on its left.
func p7RowShell(c *ui.Context, k Ink, rail ui.Color, selected bool, label string, open func(), body func()) ui.Element {
	row := ui.Row(c).FillWidth().Padding(8, 10, 8, 10).BorderWidth(0, 0, 1, 3).BorderColor(k.Hair2).Gap(9).AlignItems(ui.Start).
		Label(label).OnClick(open)
	if selected {
		row.Background(k.GoldSoft)
		rail = k.SealText
	}
	return row.DrawOver(func(p *ui.Painter, r ui.Rect) {
		p.Fill(ui.Rect{X: r.X, Y: r.Y, W: 3, H: r.H}, rail, 0)
	}).Children(body)
}

// p7NameLine is .ags-nameline: the name, then its chips, 6 apart.
func p7NameLine(c *ui.Context, name string, chips func()) {
	ui.Row(c).FillWidth().Height(18).Gap(6).AlignItems(ui.Center).Children(func() {
		ui.Text(c, name).Font(Mono).FontSize(12.5).FontWeight(600).SingleLine().Shrink(1).MinWidth(0).Margin(1, 0, 0, 0)
		chips()
	})
}

// p7AgentRow is AgentRow.tsx.
func (s *Store) p7AgentRow(c *ui.Context, k Ink, b *boardPanel, r p7Row, w float32) {
	editing := b.pick.editing
	selected := editing && b.pick.has(r.id)
	open := func() {
		if editing {
			s.boardPickAgent(b, r.boardRow)
			return
		}
		s.openBoardRow(b, r.boardRow)
	}
	rail := p7PhaseColor(k, r.phase)
	if !r.active {
		rail = ui.Color{}
	}
	row := p7RowShell(c, k, rail, selected || b.opening == r.id, r.name, open, func() {
		if editing {
			boardTick(c, k, b.pick.has(r.id))
		}
		if r.role != "" {
			RoleAvatar(c, k, r.role, 24).Label("role " + r.role)
		} else {
			s.inkFace(c, p7FaceOf(r), 24, p7InkStatusOfRow(r.phase, r.unread))
		}
		body := w - 23 - 24 - 9
		if editing {
			body -= 16 + 9
		}
		ui.Column(c).Width(body).Gap(3).Children(func() {
			p7NameLine(c, r.name, func() {
				p7Chip(c, k, p7NormalizePreset(r.preset), false)
				s.dialTag(c, k, r.id, 8.5, false)
				if r.orch {
					p7Chip(c, k, "ORCH", false)
				}
				if r.role != "" {
					p7Chip(c, k, r.role, false)
				}
				ws := r.workspaceName
				if b.opening == r.id {
					ws = "OPENING " + ws + "…"
				}
				p7Chip(c, k, ws, true)
				if !r.active {
					p7Chip(c, k, "INACTIVE", false)
				}
			})
			if r.brief != "" {
				ui.Text(c, r.brief).Font(Sans).FontSize(11.5).TextColor(k.InkSoft).SingleLine().Width(body)
			}
			ui.Column(c).Width(body).Children(func() {
				if r.view != nil {
					p7TurnView(c, k, *r.view, body)
				}
				if r.turn != nil {
					ui.Row(c).Width(body).Gap(6).Padding(3, 6).Margin(2, 0, 0, 0).Background(k.GoldSoft).Children(func() {
						ui.Text(c, fmt.Sprintf("T%d", r.turn.TurnIndex)).Font(Mono).FontSize(10.5).FontWeight(700).TextColor(k.SealText).NoWrap()
						ui.Text(c, r.turn.Snippet).Font(Mono).FontSize(10.5).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
					})
				}
				s.p7Meta(c, k, b, r, body)
			})
		})
	})
	if !r.active && b.opening != r.id {
		row.Opacity(.5)
	}
}

// p7Meta is .ags-meta: the phase, the checkpoints, how long ago, and RECOVER.
func (s *Store) p7Meta(c *ui.Context, k Ink, b *boardPanel, r p7Row, w float32) {
	col := k.Muted
	switch r.phase {
	case "working":
		col = k.SealText
	case "waiting":
		col = k.Wait
	}
	ui.Row(c).Width(w).Height(10).Gap(8).Margin(5, 0, 0, 0).AlignItems(ui.Center).Children(func() {
		meta := func(text string, col ui.Color) {
			ui.Text(c, text).Font(Mono).FontSize(8).LetterSpacing(.64).TextColor(col).NoWrap()
		}
		meta(p7PhaseLabel[r.phase], col)
		if r.turnCount > 0 {
			meta(fmt.Sprintf("%d CK", r.turnCount), k.Muted)
		}
		meta(p7AgoLabel(r.last, p7Now()), k.Muted)
		ui.Spacer(c)
		if _, ok := s.src.(source.Roster); ok && !r.active && !b.pick.editing {
			label := "RECOVER"
			if b.recovering == r.id {
				label = "RECOVERING…"
			}
			p7Button(c, k, label, false, b.recovering != "", func() { s.recoverBoardAgent(b, r.boardRow) }).Label("Recover " + r.name)
		}
	})
}

// p7TurnView is TurnView.tsx as the board skins it: the ask, the latest tool, the latest word.
func p7TurnView(c *ui.Context, k Ink, m TurnView, w float32) {
	ready := func() { ui.Text(c, "Ready").Font(Mono).FontSize(11.5).TextColor(k.Muted).Height(16.7) }
	latest := func(text, tone string) {
		col, weight := k.InkSoft, 500
		switch tone {
		case "working":
			col, weight = k.SealText, 600
		case "waiting":
			col, weight = k.Wait, 700
		}
		ui.Row(c).Width(w).Height(18.1).AlignItems(ui.Start).Children(func() {
			room := w
			if tone != "done" {
				ui.Box(c).Size(5.7, 5.7).Radius(k.R(2.85)).Background(col).Margin(6.2, 13.6, 0, .7)
				room -= 20
			}
			ui.Text(c, text).Font(Sans).FontSize(12.5).FontWeight(weight).LineHeight(1.3).TextColor(col).SingleLine().Width(room)
		})
	}
	if m.Ask == nil && m.Latest == nil && m.Title == nil && len(m.Tools) == 0 {
		if m.Tail == nil {
			ready()
		} else {
			latest(*m.Tail, "done")
		}
		return
	}
	ui.Column(c).Width(w).Gap(3).Children(func() {
		if m.Title != nil && *m.Title != "" {
			ui.Text(c, *m.Title).Font(Sans).FontSize(12.5).FontWeight(600).TextColor(k.Ink).SingleLine().Width(w)
		}
		if m.Ask != nil {
			ui.RichText(c, ui.Span{Text: "You:", Font: Mono, Size: 11.5, Weight: 600, Color: k.SealText},
				ui.Span{Text: " " + *m.Ask, Font: Mono, Size: 11.5, Color: k.Muted}).LineHeight(1.45).SingleLine().Width(w).Height(16.675).Margin(-2, 0, 2, 0)
		}
		// The board shows the newest call only (.vi-tool.older is hidden there).
		if n := len(m.Tools); n > 0 {
			call := m.Tools[n-1]
			ui.Row(c).Width(w).Height(14).Gap(3).AlignItems(ui.Center).Label(call).Children(func() {
				k.CrGlyph(c, toolGlyph(call), k.SealText, 11)
				ui.Text(c, call).Font(Mono).FontSize(10.5).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
			})
		}
		if m.Latest != nil {
			latest(m.Latest.Text, m.Latest.Tone)
		} else {
			ready()
		}
	})
}

// p7NoteExcerpt is NoteRow.tsx · noteExcerpt.
func p7NoteExcerpt(content string) string {
	var lines []string
	for _, l := range strings.Split(content, "\n") {
		l = strings.TrimSpace(strings.TrimLeft(l, "#"))
		if l != "" {
			lines = append(lines, l)
		}
		if len(lines) == 3 {
			break
		}
	}
	out := []rune(strings.Join(lines, " · "))
	if len(out) > 240 {
		out = out[:240]
	}
	if len(out) == 0 {
		return "Empty note"
	}
	return string(out)
}

// p7MatchLine is MatchLine.tsx: why an item is in the results, on the amber
// band an agent's checkpoint hit wears (.ags-hit: 3/6 in, the deep amber's 2px left).
func p7MatchLine(c *ui.Context, k Ink, parts []markPart, w float32) {
	ui.Row(c).Width(w).Height(20).Padding(3, 6, 3, 8).Margin(2, 0, 0, 0).Background(k.GoldSoft).AlignItems(ui.Center).
		DrawOver(func(p *ui.Painter, r ui.Rect) { p.Fill(ui.Rect{X: r.X, Y: r.Y, W: 2, H: r.H}, k.SealText, 0) }).Children(func() {
		marked(c, k, parts, Mono, 10.5, k.InkSoft).SingleLine().Width(w - 14)
	})
}

// p7ElementTile is .ags-el-tile: the kind's glyph on its 24 square.
func p7ElementTile(c *ui.Context, k Ink, kind string) {
	bg := k.Paper2
	if kind == "note" {
		bg = k.GoldSoft
	}
	ui.Box(c).Size(24, 24).Background(bg).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Children(func() {
		k.CrGlyph(c, kind, k.Ink, 14)
	})
}

// p7NoteRow is NoteRow.tsx.
func (s *Store) p7NoteRow(c *ui.Context, k Ink, b *boardPanel, r boardRow, card *Card, w float32, open func()) {
	editing := b.pick.editing
	p7RowShell(c, k, k.Moss, editing && b.pick.has(r.id), r.name, open, func() {
		if editing {
			boardTick(c, k, b.pick.has(r.id))
		}
		p7ElementTile(c, k, "note")
		body := w - 23 - 24 - 9
		if editing {
			body -= 16 + 9
		}
		ui.Column(c).Width(body).Gap(3).Children(func() {
			p7NameLine(c, r.name, func() {
				p7Chip(c, k, "NOTE", false)
				if card != nil && card.Locked {
					p7Chip(c, k, "LOCKED", false)
				}
				p7Chip(c, k, s.workspaceName(r.workspace), true)
			})
			// A term the name does not hold landed in the body: MatchLine gives its
			// passage (item-search.ts · snippetOf); else the note's own excerpt.
			var body2 []string
			for _, t := range termsOf(strings.TrimSpace(b.query)) {
				if !strings.Contains(strings.ToLower(r.name), t) {
					body2 = append(body2, t)
				}
			}
			if len(body2) > 0 && r.snippet != "" {
				p7MatchLine(c, k, markParts(r.snippet, body2), body)
				return
			}
			text := r.snippet
			if card != nil {
				text = p7NoteExcerpt(card.Content)
			}
			ui.Text(c, text).Font(Mono).FontSize(11).LineHeight(1.27).TextColor(k.InkSoft).Wrap().MaxLines(2).Width(body)
		})
	})
}
