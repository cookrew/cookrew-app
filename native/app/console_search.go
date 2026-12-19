package app

import (
	"fmt"
	"slices"
	"strings"
)

// THE CONSOLE'S SEARCH, AS THE DESKTOP'S (console/console-search.ts; owner
// 2026-12-05: the console's Devices level works as the desktop's). The
// desktop's box lists one machine's board; the console has every machine of
// the account and no machine entered, so it lists what every machine it can
// read says: each agent (name, task line, workspace, machine) and the browsers
// and notes each workspace's tile shows (its deck). A pick opens the row's own
// place: the agent in its machine's crew, a browser or note at its full view.

// consoleRow is console-search.ts · SearchRow.
type consoleRow struct {
	kind                     string // agent | browser | note
	key                      string
	machine, machineName     string
	workspace, workspaceName string
	// An agent's: its id (agent), harness, ORCH, the face's status and word.
	agent, preset, status, word string
	orch                        bool
	// A browser's or a note's id.
	item       string
	name, line string
}

// consoleSearchRank is console-search.ts · RANK: who needs a look is on top.
var consoleSearchRank = map[string]int{"waiting": 0, "failed": 1, "working": 2, "done": 3, "idle": 4, "offline": 5}

// consoleSeatStatus is machine-view.ts · seatPhase then inkStatusOfRow: the
// face a feed's phase draws (a reply the feed calls `replied` is one not read).
func consoleSeatStatus(phase string) string {
	switch phase {
	case "thinking", "working":
		return "working"
	case "replied":
		return "done"
	case "waiting", "offline", "failed":
		return phase
	}
	return "idle"
}

// consoleSearchRows is console-search.ts · searchRowsOf: every row the account's
// readable machines give, machine by machine, as the canvas draws them; agents
// ranked by what their face says (stable), then the browsers and notes.
func consoleSearchRows(machines []Machine) []consoleRow {
	var agents, items []consoleRow
	for _, m := range machines {
		// Only a lit screen's: what the canvas draws (canvasMachineOf).
		if m.Said != "" || m.Snapshot == nil {
			continue
		}
		name := m.nameOf()
		for i := range m.Snapshot.Workspaces {
			ws := &m.Snapshot.Workspaces[i]
			at := consoleRow{machine: m.ID, machineName: name, workspace: ws.ID, workspaceName: ws.Name}
			for _, a := range ws.Agents {
				if a.ID == "" {
					continue // seatedView: a feed row with no id is no agent
				}
				r := at
				r.kind, r.key, r.agent = "agent", m.ID+"|"+a.ID, a.ID
				r.name = a.Name
				if r.name == "" {
					r.name = a.ID
				}
				r.preset, r.orch = a.Harness, a.Orch
				r.status = consoleSeatStatus(a.Phase)
				r.word = StatusWord(r.status)
				r.line = "Nothing said yet."
				for _, p := range []*string{a.Reply, a.Task} {
					if p != nil && *p != "" {
						r.line = *p
						break
					}
				}
				agents = append(agents, r)
			}
			for _, d := range fleetDeck(ws) {
				if d.Kind != "browser" && d.Kind != "note" {
					continue
				}
				r := at
				host := ""
				if d.Host != nil {
					host = *d.Host
				}
				r.kind, r.key, r.item = d.Kind, m.ID+"|"+d.ID, d.ID
				switch {
				case d.Title != "":
					r.name = d.Title
				case host != "":
					r.name = host
				case d.Kind == "browser":
					r.name = "Browser"
				default:
					r.name = "Note"
				}
				// deckView carries no note line: a browser says its host.
				if d.Kind == "browser" {
					r.line = host
				}
				items = append(items, r)
			}
		}
	}
	slices.SortStableFunc(agents, func(a, b consoleRow) int { return consoleSearchRank[a.status] - consoleSearchRank[b.status] })
	return slices.Concat(agents, items)
}

// consoleMatch is console-search.ts · matchRows: every word of the query is
// somewhere in the row (its name, line, workspace, machine, or state / kind).
func consoleMatch(rows []consoleRow, query string) []consoleRow {
	words := strings.Fields(strings.ToLower(query))
	if len(words) == 0 {
		return slices.Clone(rows)
	}
	var out []consoleRow
	for _, r := range rows {
		state := r.kind
		if r.kind == "agent" {
			state = r.word
		}
		text := strings.ToLower(strings.Join([]string{r.name, r.line, r.workspaceName, r.machineName, state}, " "))
		all := true
		for _, w := range words {
			if !strings.Contains(text, w) {
				all = false
				break
			}
		}
		if all {
			out = append(out, r)
		}
	}
	return out
}

// consoleWaiting is console-search.ts · waitingOf: the closed box's count.
func consoleWaiting(rows []consoleRow) int {
	n := 0
	for _, r := range rows {
		if r.kind == "agent" && r.status == "waiting" {
			n++
		}
	}
	return n
}

// consoleWorking is console-search.ts · workingOf: ⋯'s "3/12 working".
func consoleWorking(rows []consoleRow) (working, total int) {
	for _, r := range rows {
		if r.kind != "agent" {
			continue
		}
		total++
		if r.status == "working" {
			working++
		}
	}
	return working, total
}

// consoleStep is console-search.ts · stepActive: ↑ and ↓, round from either end.
func consoleStep(at, count, by int) int {
	if count <= 0 {
		return -1
	}
	if at < 0 || at >= count {
		if by > 0 {
			return 0
		}
		return count - 1
	}
	return (at + by + count) % count
}

// consoleKindCounts is kindCountsOf.
func consoleKindCounts(rows []consoleRow) map[string]int {
	counts := map[string]int{"agent": 0, "browser": 0, "note": 0}
	for _, r := range rows {
		counts[r.kind]++
	}
	return counts
}

// consoleOfKind is rowsOfKind: all of them in the kinds' order, or only one kind's. The keys walk this list.
func consoleOfKind(rows []consoleRow, kind string) []consoleRow {
	var out []consoleRow
	for _, of := range p7KindOrder {
		if kind != "all" && kind != of {
			continue
		}
		for _, r := range rows {
			if r.kind == of {
				out = append(out, r)
			}
		}
	}
	return out
}

// consoleEntry is console-search.ts · BoardEntry: a head, a row (at: its place
// in the walked list), or the way to the rest of a kind.
type consoleEntry struct {
	kind  string // head row more
	of    string
	count int
	row   consoleRow
	at    int
}

// consoleEntries is boardEntries: a kind chip shows that kind whole, no heads;
// ALL shows each kind under its head, its first cap rows and an "all N".
func consoleEntries(rows []consoleRow, kind string, cap int) []consoleEntry {
	at := 0
	rowsOf := func(of string) []consoleEntry {
		var out []consoleEntry
		for _, r := range rows {
			if r.kind == of {
				out = append(out, consoleEntry{kind: "row", row: r, at: at})
				at++
			}
		}
		return out
	}
	if kind != "all" {
		return rowsOf(kind)
	}
	var out []consoleEntry
	for _, of := range p7KindOrder {
		found := rowsOf(of)
		if len(found) == 0 {
			continue
		}
		out = append(out, consoleEntry{kind: "head", of: of, count: len(found)})
		out = append(out, found[:min(cap, len(found))]...)
		if len(found) > cap {
			out = append(out, consoleEntry{kind: "more", of: of, count: len(found)})
		}
	}
	return out
}

// consoleBoardCount is the BOARD head's count: what a search found, else who has run.
func consoleBoardCount(rows []consoleRow, searching bool) string {
	if searching {
		return p7FoundWords(consoleKindCounts(rows))
	}
	live, total := 0, 0
	for _, r := range rows {
		if r.kind != "agent" {
			continue
		}
		total++
		if r.status != "idle" && r.status != "offline" {
			live++
		}
	}
	return fmt.Sprintf("%d active · %d total", live, total)
}

// consolePhase is ConsoleHeaderTools.tsx · PHASE: the rail and the word a face's status gives.
var consolePhase = map[string][2]string{
	"waiting": {"waiting", "NEEDS YOU"},
	"working": {"working", "WORKING"},
	"failed":  {"failed", "FAILED"},
	"done":    {"done", "DONE"},
	"idle":    {"quiet", "QUIET"},
	"offline": {"offline", "OFFLINE"},
}

// consolePhaseOf is the row's phase and its word, idle for a status it does not name.
func consolePhaseOf(status string) (phase, label string) {
	p, ok := consolePhase[status]
	if !ok {
		p = consolePhase["idle"]
	}
	return p[0], p[1]
}
