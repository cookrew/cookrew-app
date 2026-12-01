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
		case b.confirmStray != "":
			b.confirmStray = ""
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

func matchLine(c *ui.Context, k Ink, turn source.BoardTurn) {
	ui.Text(c, fmt.Sprintf("T%d · %s", turn.TurnIndex, turn.Snippet)).Font(Mono).FontSize(11).TextColor(k.Muted).MaxLines(2)
}
