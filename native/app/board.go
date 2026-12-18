package app

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type boardPanel struct {
	query, searched, message, opening, recovering, filter, facet string
	agents                                                       []source.RosterAgent
	hits                                                         map[string]source.BoardTurn
	cancel, cancelSearch                                         context.CancelFunc
	loading, searching, inactive                                 bool
	strays                                                       []source.StrayPane
	ending                                                       string
	scroll                                                       ui.ScrollState
	pick                                                         boardPick // RosterPanel's selection mode (board_select.go)
	p7                                                           p7BoardState
	clock                                                        map[string]boardMoment // when each agent last did something (board_order.go)
}

type boardRow struct {
	id, workspace, workspaceName, name, kind, preset, role, brief, phase, detail, snippet string
	turn                                                                                  *source.BoardTurn
	active, orch                                                                          bool
	at                                                                                    int64
	score                                                                                 int
}

func (s *Store) openBoard() {
	if s.board != nil {
		return
	}
	s.moreOpen = false
	b := &boardPanel{}
	s.board = b
	if s.ctx == nil {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	b.cancel = cancel
	src, ok := s.src.(source.Roster)
	if !ok {
		return
	}
	b.loading = true
	strays, _ := s.src.(source.Strays)
	go func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			load, stop := context.WithTimeout(ctx, 8*time.Second)
			agents, err := src.Roster(load)
			stop()
			s.update(func() {
				if s.board != b || ctx.Err() != nil {
					return
				}
				b.loading = false
				if err == nil {
					b.agents = agents
				} else if b.agents == nil {
					b.message = "Could not load the roster: " + err.Error()
				}
			})
			if strays != nil {
				load, stop := context.WithTimeout(ctx, 8*time.Second)
				panes, err := strays.StrayPanes(load)
				stop()
				s.update(func() {
					if s.board == b && b.ending == "" && err == nil {
						b.strays = panes
					}
				})
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

func (s *Store) closeBoard() {
	if b := s.board; b != nil {
		if b.cancel != nil {
			b.cancel()
		}
		if b.cancelSearch != nil {
			b.cancelSearch()
		}
		s.board = nil
	}
}

func (s *Store) searchBoardHistory(b *boardPanel) {
	query := strings.TrimSpace(b.query)
	if query == b.searched {
		return
	}
	b.searched, b.hits, b.searching = query, nil, false
	b.scroll.Y = 0
	if b.cancelSearch != nil {
		b.cancelSearch()
	}
	src, ok := s.src.(source.TurnSearch)
	if !ok || query == "" {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	b.cancelSearch, b.searching = cancel, true
	go func() {
		timer := time.NewTimer(180 * time.Millisecond)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		load, stop := context.WithTimeout(ctx, 8*time.Second)
		defer stop()
		matches, err := src.SearchTurns(load, query)
		s.update(func() {
			if s.board != b || ctx.Err() != nil {
				return
			}
			b.searching = false
			if err != nil {
				return
			}
			b.hits = make(map[string]source.BoardTurn)
			for _, hit := range matches {
				if _, exists := b.hits[hit.TerminalID]; !exists {
					b.hits[hit.TerminalID] = hit
				}
			}
		})
	}()
}

func boardWords(query, text string) bool {
	text = strings.ToLower(text)
	for _, word := range strings.Fields(strings.ToLower(query)) {
		if !strings.Contains(text, word) {
			return false
		}
	}
	return true
}

func clipRunes(text string, n int) string {
	r := []rune(text)
	if len(r) <= n {
		return text
	}
	return string(r[:n]) + "…"
}

// boardRows is every agent the board knows (in a fixed order: the local
// workspaces' crews, then the roster's) and the loaded canvas's notes and
// browsers, each with its search score. The two kinds are scored on different
// scales and never sorted together (board-sections.ts): agents keep this order
// for p7SearchOrder to rank, elements come ranked by item-search.ts's rule.
// Nothing here may depend on map order: the board rebuilds every frame, and a
// row that moves between two frames is the 12-04 flicker.
func (s *Store) boardRows(b *boardPanel) []boardRow {
	rows := make([]boardRow, 0, len(b.agents))
	terms := strings.Fields(strings.ToLower(b.query))
	byID := make(map[string]boardRow)
	var ids []string
	keep := func(r boardRow) {
		if _, ok := byID[r.id]; !ok {
			ids = append(ids, r.id)
		}
		byID[r.id] = r
	}
	cards := make(map[string]Card)
	if s.Workspace != nil {
		for _, card := range s.Workspace.Nodes {
			cards[card.ID] = card
		}
	}
	for _, ws := range s.localWorkspaces() {
		for _, a := range ws.Agents {
			r := boardRow{id: a.ID, workspace: ws.ID, workspaceName: ws.Name, name: a.Name, kind: "agent", preset: a.Harness, phase: a.Phase, active: true, orch: a.Orch}
			for _, p := range []*string{a.Status, a.Reply, a.Task} {
				if p != nil && *p != "" {
					r.detail = *p
					break
				}
			}
			keep(r)
		}
	}
	for _, a := range b.agents {
		r := byID[a.ID]
		r.id, r.name, r.kind, r.preset, r.role, r.workspace, r.workspaceName = a.ID, a.Name, "agent", a.Preset, a.Role, a.WorkspaceID, a.WorkspaceName
		r.active, r.orch, r.at = a.Active, a.Orch, a.SpawnedAt
		keep(r)
	}
	for _, id := range ids {
		r := byID[id]
		r.brief = cards[id].Brief
		fields := []boardField{{text: r.name, weight: 100}, {text: r.role, weight: 60}, {text: r.preset, weight: 50}, {text: r.workspaceName, weight: 40}, {text: r.brief, weight: 30}, {text: r.detail, weight: 10}}
		if a, ok := s.Activity[id]; ok {
			turn := TurnViewOf(&a)
			r.phase = a.Phase
			if turn.Latest != nil {
				r.detail = turn.Latest.Text
				fields = append(fields, boardField{text: r.detail, weight: 10})
			}
			for i, p := range []*string{turn.Title, turn.Ask, turn.Tail, a.Reply} {
				if p != nil {
					fields = append(fields, boardField{text: *p, weight: []int{30, 15, 10, 10}[i]})
				}
			}
			for _, tool := range turn.Tools {
				fields = append(fields, boardField{text: tool, weight: 20})
			}
		}
		r.score, _ = boardRank(terms, fields)
		if hit, ok := b.hits[id]; ok {
			r.turn = &hit
		}
		if r.score >= 0 || r.turn != nil {
			rows = append(rows, r)
		}
	}
	var elements []boardRow
	if s.Workspace != nil {
		for _, card := range s.Workspace.Nodes {
			if card.Kind != "note" && card.Kind != "browser" {
				continue
			}
			if row, ok := boardArtifact(card, s.List.ActiveID, terms); ok {
				elements = append(elements, row)
			}
		}
	}
	// item-search.ts · searchItems: score, then the canvas's order.
	slices.SortStableFunc(elements, func(a, b boardRow) int { return b.score - a.score })
	return slices.Concat(rows, elements)
}

func (s *Store) openBoardRow(b *boardPanel, r boardRow) {
	if b.opening != "" || !r.active {
		return
	}
	b.opening, b.message = r.id, ""
	s.switchFrontThen(r.workspace, func(ok bool) {
		if s.board != b {
			return
		}
		b.opening = ""
		card := s.itemCard(r.id)
		if !ok || card == nil || (r.kind == "agent" && card.Kind != "terminal") || (r.kind != "agent" && card.Kind != r.kind) {
			b.message = fmt.Sprintf("Could not open “%s” in %s", r.name, r.workspaceName)
			return
		}
		s.open = r.workspace
		if r.kind == "agent" {
			// The agent in full; a turn the search found, at that turn (turn_jump.go).
			s.goStop(StopAgents)
			if r.turn != nil {
				s.openAgentAtTurn(r.id, r.turn.TurnIndex)
			} else {
				s.openFull(r.id)
			}
		} else {
			s.goStop(StopAgents) // no artifacts page: back from the sheet lands on the Agents page
			s.openItem(r.id)
		}
		s.closeBoard()
	})
}

func (s *Store) recoverBoardAgent(b *boardPanel, r boardRow) {
	src, ok := s.src.(source.Roster)
	if !ok || b.recovering != "" {
		return
	}
	b.recovering, b.message = r.id, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 25*time.Second)
		defer cancel()
		result, err := src.RecoverAgent(ctx, r.id)
		var agents []source.RosterAgent
		if err == nil {
			agents, _ = src.Roster(ctx)
		}
		s.update(func() {
			if s.board != b {
				return
			}
			b.recovering = ""
			if agents != nil {
				b.agents = agents
			}
			if err != nil {
				b.message = err.Error()
				return
			}
			name := result.Name
			if name == "" {
				name = r.name
			}
			switch {
			case !result.OK:
				b.message = "Could not recover " + name
			case !result.Exact:
				b.message = "Restored the card for " + name + ". The previous session could not be located."
			case result.Blocked != "":
				b.message = "Restored the card for " + name + ": " + result.Blocked
			case !result.Spawned:
				b.message = name + " resumes when " + result.WorkspaceName + " opens"
			case result.Forked:
				b.message = "Recovered " + name + " from a copy of its open session"
			default:
				b.message = "Recovered " + name
			}
		})
	}()
}
