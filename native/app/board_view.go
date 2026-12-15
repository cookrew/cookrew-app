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

// boardView is BoardSearch.tsx open: the box on the bar, the board under it
// (p7_board_panel.go), and a press anywhere else folding it away.
func (s *Store) boardView(c *ui.Context, k Ink, w, h float32) {
	if s.boardBehindSheet() {
		return
	}
	b := s.board
	if c.Shortcut(0, ui.KeyEscape) {
		switch {
		case b.p7.save != nil:
			b.p7.save = nil
		case b.query != "":
			b.query = ""
		default:
			s.closeBoard()
			return
		}
	}
	if c.Shortcut(0, ui.KeySlash) {
		b.p7.refocus = true
	}
	ui.Box(c).Absolute().Size(w, h).ZIndex(115).OnClick(s.closeBoard).Children(func() {
		s.p7BoardBox(c, k, b)
		s.searchBoardHistory(b)
		actions := s.boardActions(b.query)
		if len(actions) > 0 && b.p7.save == nil && c.Shortcut(0, ui.KeyEnter) {
			s.closeBoard()
			actions[0].run()
			return
		}
		s.p7BoardPop(c, k, b, w, h, actions)
	})
}

func boardLine(c *ui.Context, k Ink, title, detail string, open func()) {
	row := ui.Column(c).FillWidth().Padding(6, 8).Gap(3).Background(k.Paper2).Radius(k.R(4))
	if open != nil {
		row.Label(title).OnClick(open)
	}
	row.Children(func() {
		ui.Text(c, title).Font(k.face()).FontWeight(600).FontSize(14).TextColor(k.Ink).SingleLine()
		if detail != "" {
			ui.Text(c, detail).Font(k.mono()).FontSize(11).TextColor(k.Muted).MaxLines(2)
		}
	})
}

// The board's rows are p7AgentRow / p7NoteRow / p7BrowserRow (p7_board_*.go).
// P4's row body and chips below are its nodes' parity piece (p4_parity_test.go).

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
				ui.Box(c).Height(16).Padding(0, 5).Radius(k.R(2)).Background(k.Gold).AlignItems(ui.Center).Children(func() {
					ui.Text(c, sp.label).Font(k.mono()).FontSize(8.5).FontWeight(600).LetterSpacing(k.track(.4)).TextColor(k.Ink).NoWrap()
				})
			case "violet":
				ui.Box(c).Height(16).Padding(0, 5).Radius(k.R(2)).Background(k.Violet).AlignItems(ui.Center).Children(func() {
					ui.Text(c, sp.label).Font(k.mono()).FontSize(8.5).FontWeight(600).LetterSpacing(k.track(.4)).TextColor(k.Card).NoWrap()
				})
			default:
				ui.Box(c).Height(16).Padding(0, 5).Radius(k.R(2)).Border(1.5, k.Rule).AlignItems(ui.Center).Children(func() {
					ui.Text(c, sp.label).Font(k.mono()).FontSize(8.5).FontWeight(600).LetterSpacing(k.track(.4)).TextColor(k.Ink).NoWrap()
				})
			}
		})
	}
	return out
}

func matchLine(c *ui.Context, k Ink, turn source.BoardTurn) {
	ui.Text(c, fmt.Sprintf("T%d · %s", turn.TurnIndex, turn.Snippet)).Font(k.mono()).FontSize(11).TextColor(k.Muted).MaxLines(2)
}
