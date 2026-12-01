package app

import (
	"fmt"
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
	// A row as AgentRow draws it (nodes/AgentAvatar, nodes/TurnView, P4): the
	// agent's ink face carrying its status, its name with the chips that say
	// what runs it, and its turn under them.
	tv := s.p4RowTurn(r)
	ui.Row(c).FillWidth().AlignItems(ui.Start).Background(k.Paper2).Radius(4).Key("board-agent-" + r.id).Label(r.name).OnClick(func() {
		if editing {
			s.boardPickAgent(b, r)
			return
		}
		s.openBoardRow(b, r)
	}).Children(func() {
		if editing {
			ui.Box(c).Padding(9, 0, 0, 7).Children(func() { boardTick(c, k, b.pick.has(r.id)) })
		}
		chips := p4RowChips(r, b.opening == r.id)
		s.p4BoardRowBody(c, k, r, tv, func(c *ui.Context) {
			for _, chip := range chips {
				chip(c)
			}
		})
		if _, ok := s.src.(source.Roster); ok && !r.active && !editing {
			label := "Recover"
			if b.recovering == r.id {
				label = "Recovering…"
			}
			ui.Box(c).Padding(8, 6, 0, 0).Children(func() {
				wallButton(c, k, label, false, func() { s.recoverBoardAgent(b, r) })
			})
		}
	})
}

// p4RowChips is what an AgentRow's name line wears beside the name
// (AgentRow.tsx): its harness, its dial, ORCH, its saved role, its workspace,
// INACTIVE, and where it is going.
func p4RowChips(r boardRow, opening bool) []func(*ui.Context) {
	type chipSpec struct {
		label string
		tone  string
	}
	var specs []chipSpec
	if r.preset != "" {
		specs = append(specs, chipSpec{r.preset, ""})
	}
	if r.orch {
		specs = append(specs, chipSpec{"ORCH", "amber"})
	}
	if r.role != "" {
		specs = append(specs, chipSpec{r.role, ""})
	}
	if r.workspaceName != "" && !opening {
		specs = append(specs, chipSpec{r.workspaceName, "violet"})
	}
	if opening {
		specs = append(specs, chipSpec{"OPENING " + r.workspaceName + "…", "violet"})
	}
	if !r.active {
		specs = append(specs, chipSpec{"INACTIVE", ""})
	}
	out := make([]func(*ui.Context), 0, len(specs))
	for _, sp := range specs {
		sp := sp
		out = append(out, func(c *ui.Context) {
			k := InkOf("ink", false)
			switch sp.tone {
			case "amber":
				ui.Box(c).Height(16).Padding(0, 5).Radius(2).Background(k.Gold).AlignItems(ui.Center).Children(func() {
					ui.Text(c, sp.label).Font(Mono).FontSize(8.5).FontWeight(600).LetterSpacing(.4).TextColor(k.Ink).NoWrap()
				})
			case "violet":
				ui.Box(c).Height(16).Padding(0, 5).Radius(2).Background(k.Violet).AlignItems(ui.Center).Children(func() {
					ui.Text(c, sp.label).Font(Mono).FontSize(8.5).FontWeight(600).LetterSpacing(.4).TextColor(k.Card).NoWrap()
				})
			default:
				ui.Box(c).Height(16).Padding(0, 5).Radius(2).Border(1.5, k.Rule).AlignItems(ui.Center).Children(func() {
					ui.Text(c, sp.label).Font(Mono).FontSize(8.5).FontWeight(600).LetterSpacing(.4).TextColor(k.Ink).NoWrap()
				})
			}
		})
	}
	return out
}

func matchLine(c *ui.Context, k Ink, turn source.BoardTurn) {
	ui.Text(c, fmt.Sprintf("T%d · %s", turn.TurnIndex, turn.Snippet)).Font(Mono).FontSize(11).TextColor(k.Muted).MaxLines(2)
}
