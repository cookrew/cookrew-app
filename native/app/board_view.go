package app

import (
	"fmt"
	"slices"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type boardAction struct {
	label, hint, words string
	run                func()
}

func (s *Store) boardActions(query string) []boardAction {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return nil
	}
	var matches []boardAction
	for _, a := range []boardAction{
		{"New workspace", "Give agents a folder of their own", "new workspace create add make", s.startWorkspaceCreate},
		{"Rename this workspace", "Change its name or icon", "rename name icon this workspace", s.openBoardRename},
	} {
		if allPrefixes(terms, strings.Fields(a.words)) {
			matches = append(matches, a)
		}
	}
	return matches
}

func allPrefixes(terms, words []string) bool {
	for _, term := range terms {
		matched := false
		for _, word := range words {
			if strings.HasPrefix(word, term) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func (s *Store) openBoardRename() {
	s.openWorkspaceWall()
	if s.wall == nil {
		return
	}
	ws := s.wallWorkspace(s.List.ActiveID)
	if ws.ID != "" {
		s.wall.edit = &workspaceEdit{original: ws, name: ws.Name, icon: ws.Icon}
	}
}

func (s *Store) boardView(c *ui.Context, k Ink, w, h float32) {
	if s.boardBehindSheet() {
		return
	}
	b := s.board
	if c.Shortcut(0, ui.KeyEscape) {
		switch {
		case b.confirmStray != "":
			b.confirmStray = ""
		case b.query != "":
			b.query = ""
		default:
			s.closeBoard()
			return
		}
	}
	width := min(630, w-16)
	right := min(float32(54), max(8, w-width-8))
	ui.Box(c).Absolute().Size(w, h).ZIndex(115).OnClick(s.closeBoard).Children(func() {
		ui.Column(c).Absolute().Right(right).Top(10).Width(width).OnClick(func() {}).Children(func() {
			ui.Row(c).FillWidth().Height(29).Padding(0, 6).Gap(6).AlignItems(ui.Center).Background(k.Card).Border(1, k.Rule).Radius(6).Children(func() {
				Glyph(c, "search", k.Muted, 14)
				ui.TextInputBase(c.Key("board-query"), &b.query).AutoFocus().Label("Board query").Placeholder("Search agents, browsers, notes…").
					PlaceholderColor(k.Muted).Height(26).Grow(1).MinWidth(0).Font(Serif).FontSize(14).TextColor(k.Ink)
				wallButton(c, k, "×", false, func() {
					if b.query != "" {
						b.query = ""
					} else {
						s.closeBoard()
					}
				})
			})
			s.searchBoardHistory(b)
			actions := s.boardActions(b.query)
			if len(actions) > 0 && c.Shortcut(0, ui.KeyEnter) {
				s.closeBoard()
				actions[0].run()
				return
			}
			rows := s.boardRows(b)
			ui.Column(c).FillWidth().Margin(16, 0, 0, 0).Background(k.Card).Border(1, k.Rule).Shadow(3, 4, 10, 0, k.ShadowSm).Children(func() {
				ui.Row(c).FillWidth().Padding(6, 9).Gap(7).AlignItems(ui.Center).Children(func() {
					ui.Text(c, "BOARD").Font(Mono).FontSize(10).FontWeight(700).TextColor(k.Ink)
					for i, kind := range []string{"", "agent", "browser", "note"} {
						label := []string{"All", "Agents", "Browsers", "Notes"}[i]
						wallButton(c, k, label, b.filter == kind, func() { b.filter = kind; b.facet = ""; b.scroll.Y = 0 })
					}
					ui.Box(c).Grow(1)
					s.boardSelectButton(c, k, b)
				})
				if b.message != "" {
					ui.Text(c, b.message).Margin(4, 9).FontSize(12).TextColor(k.Wait)
				}
				ui.Scroll(c).FillWidth().MaxHeight(max(75, h-112)).TrackScroll(&b.scroll).Key("board-results").Children(func() {
					ui.Column(c).FillWidth().Padding(4, 9, 9, 9).Gap(5).Children(func() {
						for _, action := range actions {
							boardLine(c, k, action.label, action.hint, func() { s.closeBoard(); action.run() })
						}
						shown, quiet := 0, 0
						for _, r := range rows {
							if b.filter != "" && b.filter != r.kind {
								continue
							}
							if !r.active && strings.TrimSpace(b.query) == "" && !b.inactive {
								quiet++
								continue
							}
							shown++
							s.boardResult(c, k, b, r)
						}
						if quiet > 0 {
							boardLine(c, k, fmt.Sprintf("Inactive agents (%d)", quiet), "", func() { b.inactive = true })
						}
						if b.loading || b.searching {
							ui.Text(c, "Searching the board…").Font(Mono).FontSize(11).TextColor(k.Muted)
						}
						if shown == 0 && quiet == 0 && len(actions) == 0 && !b.loading && !b.searching {
							ui.Text(c, "Nothing matches").Font(Mono).FontSize(11).TextColor(k.Muted)
						}
						if strings.TrimSpace(b.query) == "" {
							s.boardStrays(c, k, b)
						}
					})
				})
				s.boardEditBar(c, k, b)
			})
		})
	})
}

func boardLine(c *ui.Context, k Ink, title, detail string, open func()) {
	row := ui.Column(c).FillWidth().Padding(6, 8).Gap(3).Background(k.Paper2).Radius(4)
	if open != nil {
		row.Label(title).OnClick(open)
	}
	row.Children(func() {
		ui.Text(c, title).Font(Serif).FontWeight(600).FontSize(14).TextColor(k.Ink).SingleLine()
		if detail != "" {
			ui.Text(c, detail).Font(Mono).FontSize(11).TextColor(k.Muted).MaxLines(2)
		}
	})
}

func (s *Store) boardResult(c *ui.Context, k Ink, b *boardPanel, r boardRow) {
	editing := b.pick.editing
	// An element's press while selecting ticks it (RosterPanel.tsx · openElement): no workspace check.
	openElement := func() {
		if editing {
			b.pick.toggle(r.id)
			return
		}
		s.openBoardRow(b, r)
	}
	element := func() {
		if card := s.itemCard(r.id); r.kind == "browser" && card != nil {
			s.browserRow(c, k, *card, s.workspaceName(r.workspace), strings.TrimSpace(b.query), openElement)
			return
		}
		boardLine(c, k, r.name, r.kind+" · "+r.snippet, openElement)
	}
	if r.kind != "agent" && !editing {
		element()
		return
	}
	if r.kind != "agent" {
		ui.Row(c).FillWidth().Gap(7).AlignItems(ui.Center).Children(func() {
			boardTick(c, k, b.pick.has(r.id))
			ui.Column(c).Grow(1).MinWidth(0).Children(element)
		})
		return
	}
	// What it runs on beside what it is (DialTag); a saved role wears its coin (RoleAvatar).
	meta := []string{r.preset, r.role, r.workspaceName, r.phase}
	if r.orch {
		meta = append(meta, "ORCH")
	}
	if !r.active {
		meta = append(meta, "INACTIVE")
	}
	if b.opening == r.id {
		meta = append(meta, "OPENING…")
	}
	ui.Row(c).FillWidth().Padding(5, 7).Gap(8).AlignItems(ui.Center).Background(k.Paper2).Radius(4).Children(func() {
		if editing {
			boardTick(c, k, b.pick.has(r.id))
		}
		if r.role != "" {
			RoleAvatar(c, k, r.role, 24).Label("role " + r.role)
		}
		ui.Column(c).Grow(1).MinWidth(0).Gap(3).Label(r.name).OnClick(func() {
			if editing {
				s.boardPickAgent(b, r)
				return
			}
			s.openBoardRow(b, r)
		}).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, r.name).Font(Serif).FontWeight(700).FontSize(15).TextColor(k.Ink).SingleLine().Shrink(1)
				s.dialTag(c, k, r.id, 10, false)
			})
			ui.Text(c, strings.Join(slices.DeleteFunc(meta, func(m string) bool { return strings.TrimSpace(m) == "" }), " · ")).Font(Mono).FontSize(10).TextColor(k.Muted).SingleLine()
			for _, text := range []string{r.brief, r.detail} {
				if text != "" {
					ui.Text(c, text).Font(Serif).FontSize(13).TextColor(k.Ink).MaxLines(2)
				}
			}
			if r.turn != nil {
				matchLine(c, k, *r.turn)
			}
		})
		if _, ok := s.src.(source.Roster); ok && !r.active && !editing {
			label := "Recover"
			if b.recovering == r.id {
				label = "Recovering…"
			}
			wallButton(c, k, label, false, func() { s.recoverBoardAgent(b, r) })
		}
	})
}

func matchLine(c *ui.Context, k Ink, turn source.BoardTurn) {
	ui.Text(c, fmt.Sprintf("T%d · %s", turn.TurnIndex, turn.Snippet)).Font(Mono).FontSize(11).TextColor(k.Muted).MaxLines(2)
}
