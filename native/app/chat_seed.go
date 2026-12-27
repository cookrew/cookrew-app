package app

import "strings"

// THE TRANSCRIPT AHEAD OF ITS RECORD (owner 12-20: 「UIUX先动」, the transcript's load named). An
// agent opened in full for the first time read "Reading the conversation…" until its record
// answered. The Active feed already holds its last turns (the ledger, slipTurns) and the turn in
// hand (its activity): they are drawn as the record's own turns at once, at the foot, and the
// record takes their place when it answers. Nothing of them is kept: a seed is never a page.

// chatSeedMax is how many of the feed's turns stand in for the record.
const chatSeedMax = 6

// chatSeed fills a transcript not read yet with the turns the feed holds for its agent.
func (s *Store) chatSeed(m *chatModel) {
	a, ok := s.agentInFleet(m.id)
	if !ok || s.slips.hist == nil || s.slips.hist[a.ID] == nil {
		return
	}
	recs := s.slips.hist[a.ID].records
	if len(recs) > chatSeedMax {
		recs = recs[len(recs)-chatSeedMax:]
	}
	done := true
	for _, r := range recs {
		if strings.TrimSpace(r.Prompt) == "" && strings.TrimSpace(r.Reply) == "" {
			continue
		}
		m.blocks = append(m.blocks, TraceBlock{ID: "seed-" + itoa(len(m.blocks)), Ordinal: len(m.blocks) + 1,
			Prompt: r.Prompt, Reply: r.Reply, StartedAt: r.StartedAt, EndedAt: r.EndedAt})
		if r.PromptCut != nil { // the record brings the rest (prompt_cut.go)
			b := &m.blocks[len(m.blocks)-1]
			b.Prompt, b.cut = strings.TrimSpace(r.Prompt)+"…", true
		}
		done = !turnRecordOpen(r)
	}
	// The turn in hand, when the ledger has not got it yet: its prompt, still open.
	if act := s.activityOf(a); act != nil && (act.Phase == "thinking" || act.Phase == "waiting") && act.Prompt != nil {
		prompt := strings.TrimSpace(*act.Prompt)
		n := len(m.blocks)
		if prompt != "" && (n == 0 || strings.TrimSpace(m.blocks[n-1].Prompt) != prompt || m.blocks[n-1].Reply != "") {
			block := TraceBlock{ID: "seed-" + itoa(n), Ordinal: n + 1, Prompt: prompt}
			if act.TurnStartedAt != nil {
				block.StartedAt = *act.TurnStartedAt
			}
			m.blocks = append(m.blocks, block)
		}
		done = false
	}
	if len(m.blocks) == 0 {
		return
	}
	m.ahead, m.final, m.total = true, done, len(m.blocks)
}

// shedSeed drops the feed's turns as the record's own arrive (or its failure is said).
func (m *chatModel) shedSeed() {
	if !m.ahead {
		return
	}
	m.ahead, m.blocks, m.total, m.heights = false, nil, 0, nil
}
