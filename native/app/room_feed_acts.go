package app

import (
	"slices"

	"github.com/egoist/mygo/ui"
)

// What a person does to an agent from the group chat itself (owner 12-16, board L250, measured:
// answering a question took the dock and the full view, stopping one took its full view):
//
//   - its question stands under its message, the same rows the full view's box draws, and a tap
//     answers it there; a row that wants words after it (Esc, "type") goes on in the full view,
//     whose box types to the agent;
//   - a working agent's message carries Stop beside Reply: the Esc its terminal would take;
//   - "N NEED YOU" over the chat is a button: it brings the first of them into sight.

// chatQuestion draws a's question under its message when it waits on one; true when it did.
func (s *Store) chatQuestion(c *ui.Context, k Ink, a FleetAgent, width float32) bool {
	v := s.waitViewOf(a.ID)
	if v == nil || s.member != nil {
		return false // a member's answer is batch 2's (its route is the owner's alone today)
	}
	row := whoRow{ID: a.ID, Name: a.Name, Preset: a.Harness, Orch: a.Orch, Status: "waiting"}
	if i := slices.IndexFunc(s.promptRows(), func(r whoRow) bool { return r.ID == a.ID }); i >= 0 {
		row = s.promptRows()[i]
	}
	card := ui.Box(c.Key("chat-question-" + a.ID)).Width(width)
	if s.slips.jump == a.ID {
		card.ScrollIntoView() // brought into sight (NEED YOU, the dock, an @): the rows, not only the head
		s.slips.jump = ""
	}
	card.Children(func() {
		s.waitBox(c, k, a.ID, a.Name, row, v, float64(width), false, true)
	})
	return true
}

// feedFootWords is the foot of a question in the chat: the box under it talks to the room, so its
// one-key answers are not offered; words are, through the agent's @.
func feedFootWords(v *waitView, name string) (string, string) {
	if v.sent != noneSent {
		return footWords(v)
	}
	if hasWordsRow(v.choice) {
		return "tap an option · or @" + name + " with your answer", "its own question, mirrored"
	}
	return "tap an option", "its own question, mirrored"
}

// chatStop is a working agent's Stop: the Esc its terminal takes to stop the turn.
func (s *Store) chatStop(a FleetAgent) {
	s.trayKey(a.ID, "\x1b")
	s.leaveToast(a.Name, "stop")
}

// chatNeedYou is "N NEED YOU", pressable: the first agent that waits on you comes into sight.
func (s *Store) chatNeedYou(c *ui.Context, k Ink, hitl []FleetAgent) {
	label := itoa(len(hitl)) + " NEED YOU"
	b := ui.Box(c.Key("chat-need-you")).Padding(4, 6).Margin(-4, 0, -4, 0).Radius(k.R(6)).Label("Show who needs you").Children(func() {
		chatCaption(c, k, label, k.Wait)
	})
	tapButton(b, k.Wait, k.R(6), false, func() { s.chatFind(hitl[0]) })
}
