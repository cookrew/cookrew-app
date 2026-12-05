package app

import (
	"fmt"
	"slices"
	"strings"
	"time"
)

// The board's rows as RosterPanel.tsx builds them: agent-rows.ts
// (buildAgentRows: live by last activity, the never-run folded as quiet),
// agent-facets.ts (the chips, opening on the loaded workspace) and
// board-sections.ts (a search's rows by kind).

// p7Now is the board's clock (RosterPanel.tsx · now): the parity test holds it.
var p7Now = func() int64 { return time.Now().UnixMilli() }

// p7Filter is agent-facets.ts · AgentFilter: OR within a facet, AND across.
type p7Filter struct {
	presets, roles, workspaceIDs, states []string
}

func (f p7Filter) active() bool {
	return len(f.presets)+len(f.roles)+len(f.workspaceIDs)+len(f.states) > 0
}

// p7DefaultFilter is defaultFilter: the board opens on the loaded workspace.
func p7DefaultFilter(active string) p7Filter {
	if active == "" {
		return p7Filter{}
	}
	return p7Filter{workspaceIDs: []string{active}}
}

var p7PresetAliases = map[string]string{
	"claude": "Claude Code", "claude code": "Claude Code", "codex": "Codex", "pi": "Pi", "shell": "Shell",
	"opencode": "OpenCode", "agy": "Antigravity CLI", "antigravity": "Antigravity CLI", "antigravity cli": "Antigravity CLI",
	"devin": "Devin", "dsh": "DeepSeek Harness", "deepseek": "DeepSeek Harness", "deepseek harness": "DeepSeek Harness", "alma": "Alma",
}

// p7NormalizePreset is normalizePreset: known aliases fold, others stay as they are.
func p7NormalizePreset(preset string) string {
	if v, ok := p7PresetAliases[strings.ToLower(strings.TrimSpace(preset))]; ok {
		return v
	}
	return preset
}

func p7StateOf(active bool) string {
	if active {
		return "active"
	}
	return "inactive"
}

// p7Passes is applyFilter for one row.
func (f p7Filter) passes(r p7Row) bool {
	if len(f.presets) > 0 && !slices.Contains(f.presets, p7NormalizePreset(r.preset)) {
		return false
	}
	if len(f.roles) > 0 && (r.role == "" || !slices.Contains(f.roles, r.role)) {
		return false
	}
	if len(f.workspaceIDs) > 0 && !slices.Contains(f.workspaceIDs, r.workspace) {
		return false
	}
	if len(f.states) > 0 && !slices.Contains(f.states, p7StateOf(r.active)) {
		return false
	}
	return true
}

// p7FacetItem is one chip: what it reads, how many, and (a workspace) its id.
type p7FacetItem struct {
	value, id string
	count     int
}

// p7FacetGroup is one facet's chips and the filter field it toggles.
type p7FacetGroup struct {
	field *[]string
	items []p7FacetItem
}

func p7Tally(values []string) []p7FacetItem {
	counts := map[string]int{}
	var order []string
	for _, v := range values {
		if v == "" {
			continue
		}
		if counts[v] == 0 {
			order = append(order, v)
		}
		counts[v]++
	}
	out := make([]p7FacetItem, 0, len(order))
	for _, v := range order {
		out = append(out, p7FacetItem{value: v, count: counts[v]})
	}
	slices.SortStableFunc(out, func(a, b p7FacetItem) int {
		if a.count != b.count {
			return b.count - a.count
		}
		return localeCompare(a.value, b.value)
	})
	return out
}

// p7Facets is buildFacets in FacetBar's order: states, presets, roles, workspaces.
func p7Facets(rows []p7Row, f *p7Filter) []p7FacetGroup {
	var states, presets, roles []string
	var spaces []p7FacetItem
	seen := map[string]int{}
	for _, r := range rows {
		states = append(states, p7StateOf(r.active))
		presets = append(presets, p7NormalizePreset(r.preset))
		roles = append(roles, r.role)
		if i, ok := seen[r.workspace]; ok {
			spaces[i].count++
			continue
		}
		seen[r.workspace] = len(spaces)
		spaces = append(spaces, p7FacetItem{value: r.workspaceName, id: r.workspace, count: 1})
	}
	return []p7FacetGroup{
		{&f.states, p7Tally(states)}, {&f.presets, p7Tally(presets)}, {&f.roles, p7Tally(roles)}, {&f.workspaceIDs, spaces},
	}
}

// p7Row is agent-rows.ts · AgentRow, over the board's own row.
type p7Row struct {
	boardRow
	phase     string // working waiting failed done offline quiet
	unread    bool
	view      *TurnView
	turnCount int
	last      int64
	order     int // the roster's order, which ties keep
}

// p7HasTurn is hasTurn: something was asked, replied, or is on screen.
func p7HasTurn(a *Activity) bool {
	if a == nil {
		return false
	}
	if a.Prompt != nil || a.Reply != nil {
		return true
	}
	for _, l := range a.Lines {
		if strings.TrimSpace(l) != "" {
			return true
		}
	}
	return false
}

// p7PhaseOf is phaseOf.
func p7PhaseOf(a *Activity, active bool, view *TurnView) string {
	if !active {
		return "offline"
	}
	if a == nil {
		if view == nil {
			return "quiet"
		}
		return "done"
	}
	if (a.Phase == "replied" || a.Phase == "idle") && m17TurnFailure(a.Reply, a.Lines) != nil {
		return "failed"
	}
	switch a.Phase {
	case "thinking":
		return "working"
	case "waiting":
		return "waiting"
	case "replied":
		return "done"
	}
	if view == nil {
		return "quiet"
	}
	return "done"
}

// p7Rows joins the board's agent rows to the live turn state, in the roster's order.
func (s *Store) p7Rows(rows []boardRow) []p7Row {
	order := map[string]int{}
	for _, ws := range s.localWorkspaces() {
		for _, a := range ws.Agents {
			if _, ok := order[a.ID]; !ok {
				order[a.ID] = len(order)
			}
		}
	}
	if s.board != nil {
		for i, a := range s.board.agents {
			order[a.ID] = i
		}
	}
	out := make([]p7Row, 0, len(rows))
	for _, r := range rows {
		if r.kind != "agent" {
			continue
		}
		row := p7Row{boardRow: r, order: order[r.id], last: r.at}
		if a, ok := s.Activity[r.id]; ok {
			if p7HasTurn(&a) {
				v := TurnViewOf(&a)
				row.view = &v
			}
			row.unread = a.Phase == "replied"
			row.turnCount = a.TurnCount
			row.last = int64(p2SortKeyOf(a))
			if s.board != nil {
				row.last = s.board.lastDid(r.id, a)
			}
			row.phase = p7PhaseOf(&a, r.active, row.view)
		} else {
			row.phase = p7PhaseOf(nil, r.active, nil)
		}
		out = append(out, row)
	}
	return out
}

// p7Split is buildAgentRows' split: live by last activity, quiet by spawn time.
func p7Split(rows []p7Row) (live, quiet []p7Row) {
	for _, r := range rows {
		if r.view == nil {
			quiet = append(quiet, r)
		} else {
			live = append(live, r)
		}
	}
	byOrder := func(a, b p7Row) int { return a.order - b.order }
	slices.SortStableFunc(live, byOrder)
	slices.SortStableFunc(live, func(a, b p7Row) int { return p7CmpDesc(a.last, b.last) })
	slices.SortStableFunc(quiet, byOrder)
	slices.SortStableFunc(quiet, func(a, b p7Row) int { return p7CmpDesc(a.at, b.at) })
	return live, quiet
}

func p7CmpDesc(a, b int64) int {
	switch {
	case a > b:
		return -1
	case a < b:
		return 1
	}
	return 0
}

// p7AgoLabel is AgentRow.tsx · agoLabel.
func p7AgoLabel(since, now int64) string {
	mins := max(0, (now-since)/60000)
	if mins < 1 {
		return "now"
	}
	if mins < 60 {
		return fmt.Sprintf("%dm", mins)
	}
	if h := mins / 60; h < 24 {
		return fmt.Sprintf("%dh", h)
	}
	return fmt.Sprintf("%dd", mins/60/24)
}

// p7PhaseLabel is AgentRow.tsx · PHASE_LABEL.
var p7PhaseLabel = map[string]string{"working": "WORKING", "waiting": "NEEDS YOU", "failed": "FAILED", "done": "DONE", "offline": "OFFLINE", "quiet": "QUIET"}

// p7InkStatusOfRow is ink-status.ts · inkStatusOfRow.
func p7InkStatusOfRow(phase string, unread bool) string {
	switch phase {
	case "done":
		if unread {
			return "done"
		}
		return "idle"
	case "quiet":
		return "idle"
	}
	return phase
}

// board-sections.ts: KIND_ORDER, KIND_WORDS, SECTION_CAP.
var (
	p7KindOrder = []string{"agent", "browser", "note"}
	p7KindOne   = map[string]string{"agent": "agent", "browser": "browser", "note": "note"}
	p7KindMany  = map[string]string{"agent": "agents", "browser": "browsers", "note": "notes"}
)

const p7SectionCap = 5

// p7FoundWords is foundWords: what a search found, by kind.
func p7FoundWords(counts map[string]int) string {
	var parts []string
	for _, k := range p7KindOrder {
		if n := counts[k]; n > 0 {
			w := p7KindMany[k]
			if n == 1 {
				w = p7KindOne[k]
			}
			parts = append(parts, fmt.Sprintf("%d %s", n, w))
		}
	}
	if len(parts) == 0 {
		return "nothing found"
	}
	return strings.Join(parts, " · ")
}

// p7Entry is board-sections.ts · SearchEntry: a head, a row, or the way to the rest of a kind.
type p7Entry struct {
	kind  string // head agent element more quietToggle
	of    string
	count int
	agent p7Row
	item  boardRow
}

// p7SearchEntries is searchEntries: ALL is a few of each kind under its head, a kind is all of it.
func p7SearchEntries(agents []p7Row, items []boardRow, kind string) []p7Entry {
	rowsOf := func(of string) []p7Entry {
		var out []p7Entry
		if of == "agent" {
			for _, r := range agents {
				out = append(out, p7Entry{kind: "agent", agent: r})
			}
			return out
		}
		for _, it := range items {
			if it.kind == of {
				out = append(out, p7Entry{kind: "element", item: it})
			}
		}
		return out
	}
	if kind != "all" {
		return rowsOf(kind)
	}
	var out []p7Entry
	for _, of := range p7KindOrder {
		rows := rowsOf(of)
		if len(rows) == 0 {
			continue
		}
		out = append(out, p7Entry{kind: "head", of: of, count: len(rows)})
		out = append(out, rows[:min(len(rows), p7SectionCap)]...)
		if len(rows) > p7SectionCap {
			out = append(out, p7Entry{kind: "more", of: of, count: len(rows)})
		}
	}
	return out
}
