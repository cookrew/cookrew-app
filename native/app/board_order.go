package app

import (
	"slices"
	"strings"
)

// The order a searched board draws its rows in, as RosterPanel.tsx gave it:
// agent-search.ts ranks [...live, ...quiet] by score and a tie keeps that
// activity ranking ("search refines the list, it does not reshuffle it"),
// agents found only in their history follow every direct hit, and the
// elements are ranked apart (board-sections.ts). Every input is ordered, so
// the same search draws the same rows on every frame.

// p7Found is the board's agents and elements for the panel, in drawing order.
func (s *Store) p7Found(b *boardPanel) (agents []p7Row, items []boardRow) {
	all := s.boardRows(b)
	for _, r := range all {
		if r.kind != "agent" {
			items = append(items, r)
		}
	}
	agents = s.p7Rows(all)
	if strings.TrimSpace(b.query) != "" {
		agents = p7SearchOrder(agents)
	}
	return agents, items
}

// p7SearchOrder is searchAgents over buildAgentRows' live then quiet, with
// RosterPanel.tsx's history-only hits after the direct ones.
func p7SearchOrder(rows []p7Row) []p7Row {
	live, quiet := p7Split(rows)
	var direct, historical []p7Row
	for _, r := range slices.Concat(live, quiet) {
		if r.score >= 0 {
			direct = append(direct, r)
		} else {
			historical = append(historical, r)
		}
	}
	slices.SortStableFunc(direct, func(a, b p7Row) int { return b.score - a.score })
	return slices.Concat(direct, historical)
}

// boardMoment is activity-clock.ts: when an agent last DID something. The
// tracker restamps updatedAt on every push whether or not anything happened,
// so ranking on it reorders the list on its own. A row moves only when its
// signature does: the phase, a turn, a tool, the title, the prompt, the reply.
type boardMoment struct {
	sig boardSignature
	at  int64
}

// boardSignature is activitySignature: what is worth reordering for. Not the
// streaming status or message, and the tools by count, not by text.
type boardSignature struct {
	phase                string
	turnCount, tools     int
	started              float64
	title, prompt, reply string
}

func boardSignatureOf(a Activity) boardSignature {
	text := func(p *string) string {
		if p == nil {
			return "\x00"
		}
		return *p
	}
	sig := boardSignature{phase: a.Phase, turnCount: a.TurnCount, started: -1, title: text(a.Title), prompt: text(a.Prompt), reply: text(a.Reply)}
	if a.TurnStartedAt != nil {
		sig.started = *a.TurnStartedAt
	}
	if a.Glance != nil {
		sig.tools = len(a.Glance.Tools)
	}
	return sig
}

// lastDid is the agent's moment on the board's clock. A first sighting keeps
// its own last moment (seedOf: opening the board is not an event); a changed
// signature reads now; anything else keeps the moment it had.
func (b *boardPanel) lastDid(id string, a Activity) int64 {
	sig := boardSignatureOf(a)
	seen, ok := b.clock[id]
	switch {
	case ok && seen.sig == sig:
		return seen.at
	case ok:
		seen = boardMoment{sig: sig, at: p7Now()}
	default:
		seen = boardMoment{sig: sig, at: int64(p2SortKeyOf(a))}
	}
	if b.clock == nil {
		b.clock = map[string]boardMoment{}
	}
	b.clock[id] = seen
	return seen.at
}
