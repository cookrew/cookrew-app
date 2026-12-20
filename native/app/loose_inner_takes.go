package app

import "strings"

// WORDS TAKEN INTO A RUNNING TURN KEEP THEIR BUBBLE (QA 0.8.215, DURING-BASH): an @ while the agent
// works is typed into its turn (a room's handover, typedHandover in main), and the agent reads it
// inside that turn. No turn record carries it as a prompt, so the feed showed the answer under the
// turn's own prompt alone and the sender's words nowhere. The handover's record (source.LooseTake)
// says when it was taken: one that falls inside a turn stands as its own bubble after that turn's
// prompt, under its speaker's name.

// looseTakenWithin is the handovers to agent id taken strictly after from and no later than to
// (to 0: open), each message a bubble; skip is a turn's own prompt (a handover that opened it).
func (s *Store) looseTakenWithin(id string, from, to float64, skip string) []roundPrompt {
	if from <= 0 {
		return nil
	}
	own := strings.TrimSpace(strings.ReplaceAll(skip, "\r\n", "\n"))
	var out []roundPrompt
	for _, t := range s.loose.taken {
		if t.TerminalID != id || t.At <= from || (to > 0 && t.At > to) || len(t.Texts) == 0 {
			continue
		}
		lines := make([]looseLine, 0, len(t.Texts))
		said := make([]string, 0, len(t.Texts))
		for j, words := range t.Texts {
			if strings.TrimSpace(words) == "" {
				continue
			}
			who := ""
			if j < len(t.Who) {
				who = t.Who[j]
			}
			lines = append(lines, looseLine{text: strings.TrimSpace(words), who: who})
			said = append(said, strings.TrimSpace(t.Line(j)))
		}
		if len(lines) == 0 || strings.Join(said, "\n") == own {
			continue
		}
		out = append(out, speakerPrompts(lines, t.At)...)
	}
	return out
}
