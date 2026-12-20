package app

// A SHARED CARD'S TURN NAMES WHO SAID IT (L452): a room member's @ reaches the agent through the
// room's Active board (a handover, "who: words" a line), not as a room ask, so its turn carries no
// room mark and its facts would say the owner. Its lines name their speakers: each is drawn under
// its own, the words without the name.

// roomTurnSaid draws a room card's turn prompt as its messages, each with its tag: the room's
// lines it carried (p4RoomSaid), else the speakers its own lines name. False when neither applies
// (the caller draws one bubble under the turn's tag).
//
// A card that is not the room's own (an agent a member made, L452 on 0.8.218) has no facts: its lines
// that name a speaker are drawn the same way, the rest untagged.
func (s *Store) roomTurnSaid(a *FleetAgent, prompt string, translated *string, room p7RowRoom, draw func(words, tag, username string)) bool {
	fallback := ""
	if room.Facts != nil {
		if p4RoomSaid(prompt, translated, room.Facts, room.Names, draw) {
			return true
		}
		if room.Facts.FromRoom {
			return false
		}
		fallback = room.Facts.Tag
	}
	if translated != nil {
		return false
	}
	lines := s.promptSpeakerLines(a.ID, prompt, room.Names)
	if lines == nil {
		return false
	}
	for _, l := range lines {
		tag := fallback
		if l.who != "" {
			tag = "@" + l.who
		}
		words := l.text
		if words == "" {
			words = "(empty prompt)"
		}
		draw(words, tag, l.who)
	}
	return true
}

// promptSpeakerLines is a prompt's messages with their speakers when any line names one: a
// handover of the Active board's words to this agent, else "who: words" lines on the room's
// people and names. nil when no line names anybody.
func (s *Store) promptSpeakerLines(id, text string, names []string) []looseLine {
	if lines := s.looseLines(id, text); anySpeaker(lines) {
		return lines
	}
	if lines := s.roomPromptLines(text, names...); anySpeaker(lines) {
		return lines
	}
	return nil
}

func anySpeaker(lines []looseLine) bool {
	for _, l := range lines {
		if l.who != "" {
			return true
		}
	}
	return false
}
