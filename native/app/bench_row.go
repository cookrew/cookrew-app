package app

import (
	"fmt"
	"slices"

	"github.com/egoist/mygo/ui"
)

// THE BENCH AS AN IM'S LIST OF CHATS (owner 12-25: 按最后发言顺序排列全部 agent，由近及远；还要显示最后
// 一句聊天内容，类似于其他 IM): every agent of the room, the one that spoke last on top, each with its
// last message and when it was said.

// saidAt is when an agent's last message was said (epoch ms on its machine): the prompt of the turn
// in hand, else its last reply. A machine that does not say it leaves what its turn or phase knows.
func (s *Store) saidAt(a FleetAgent) float64 {
	var at float64
	if a.SaidAt != nil {
		at = *a.SaidAt
	}
	if act, ok := s.Activity[a.ID]; ok && act.TurnStartedAt != nil {
		at = max(at, *act.TurnStartedAt) // the live report is ahead of the fleet's
	}
	if at == 0 && a.Turns > 0 && a.PhaseSince != nil {
		at = *a.PhaseSince
	}
	return at
}

// benchOf is every agent of the room once, the last to speak first; those that never spoke stand
// at the end. A shell says nothing and is no agent: it stands on the Shelf (shell_card.go).
func (s *Store) benchOf(lanes chatStations) []FleetAgent {
	var all []FleetAgent
	at := map[string]float64{}
	// One waiting also stands in the timeline, and must not be listed twice.
	for _, group := range [][]FleetAgent{lanes.waiting, lanes.feed, lanes.bench} {
		for _, a := range group {
			if _, seen := at[a.ID]; !seen && !isShell(a) {
				at[a.ID] = s.saidAt(a)
				all = append(all, a)
			}
		}
	}
	slices.SortStableFunc(all, func(a, b FleetAgent) int { return compareChatTime(at[b.ID], at[a.ID]) })
	return all
}

// benchLine is an agent's last message on one line: the words of its transcript's last message (the
// fleet's said), a live turn's own words and prompt being ahead of it. "" when nothing is known.
func (s *Store) benchLine(ws *FleetWorkspace, a FleetAgent) string {
	reply := ""
	if a.Reply != nil {
		reply = oneLine(plainText(*a.Reply))
	}
	said := oneLine(plainText(a.Said))
	if act, ok := s.Activity[a.ID]; ok && a.Phase == "thinking" {
		if act.Glance != nil && act.Glance.Message != nil && reply != "" {
			return reply // the words on its screen now
		}
		// Asked, and the transcript not read since: the prompt is the newest message.
		unread := a.SaidAt == nil || act.TurnStartedAt == nil || *a.SaidAt <= *act.TurnStartedAt
		if act.Prompt != nil && realPrompt(*act.Prompt) && (said == "" || a.SaidBy == "prompt" || unread) {
			if line := s.benchPrompt(ws, a, *act.Prompt); line != "" {
				return line
			}
		}
	}
	switch {
	case said == "":
		return reply // an older machine, or a harness whose transcript is not read
	case a.SaidBy == "prompt":
		return s.benchPrompt(ws, a, said)
	}
	return said
}

// benchPrompt is a prompt's last message with who said it: "You: …", an agent's or a member's name.
func (s *Store) benchPrompt(ws *FleetWorkspace, a FleetAgent, prompt string) string {
	said := s.loosePrompts(a, roundPrompt{text: prompt, at: s.slipSince(a)})
	last := said[len(said)-1]
	words := oneLine(last.text)
	if words == "" {
		return ""
	}
	from, person := s.promptSpeaker(ws, last)
	who := "You"
	switch {
	case from != nil:
		who = from.Name
	case last.name != "":
		who = last.name
	case person != "":
		who = person
	}
	return who + ": " + words
}

// chatSideAgent is one agent of the room as an IM's chat: face, name and when it last spoke, under
// them its state and its last message; a press anywhere on it opens it in full (owner 12-10: no
// separate open button).
func (s *Store) chatSideAgent(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent) {
	status := s.benchStatus(a)
	word, tone := s.shownWord(a.ID, status, agentWord(a, status))
	col, _ := stateColor(k, status)
	col = toneColor(k, tone, col)
	open := func() { s.chatFull(a) }
	size, h, nameSize, small := float32(30), float32(44), float32(13), float32(11.5)
	if k.sorbet != nil {
		size, h, nameSize, small = sorbetAgentFace, 58, 15, 12.5
	}
	line, when := s.benchLine(ws, a), chatWhen(s.saidAt(a))
	// At rest the message alone says it; any other state leads it, as an IM's "typing…" does.
	state := word
	if line != "" && status == "idle" && tone != "monitoring" && tone != "delegating" {
		state = ""
	}
	side := tapFeel(ui.Row(c.Key("chat-side-"+a.ID)).FillWidth().MinHeight(h).AlignItems(ui.Center).Gap(8).
		Label("Open "+a.Name+", "+word).OnClick(open), k.Ink, 0)
	s.agentHold(side, a.ID, a.Name)
	side.Children(func() {
		s.chatFace(c, k, a, status, size, open)
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(6).Children(func() {
				name := ui.Text(c, a.Name).Tooltip(a.Name).Font(k.face()).FontSize(nameSize).LineHeight(1.2).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
				if k.sorbet != nil {
					name.Font(sorbetHeavy)
				}
				if by := madeByWords(a); by != "" {
					ui.Text(c, by).Font(k.metaFace()).FontSize(10).TextColor(k.Muted).SingleLine().MaxWidth(70).Shrink(0)
				}
				if when != "" {
					ui.Text(c, when).Font(k.metaFace()).FontSize(10).TextColor(k.Muted).NoWrap().Shrink(0)
				}
			})
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(5).Children(func() {
				if state != "" {
					ui.Text(c, state).Font(k.face()).FontSize(small).FontWeight(600).LineHeight(1.25).TextColor(col).NoWrap().Shrink(0)
				}
				ui.Text(c, line).Font(k.face()).FontSize(small).LineHeight(1.25).TextColor(k.Muted).SingleLine().Grow(1).Shrink(1).MinWidth(0)
				if n := len(a.Attachments); n > 0 {
					ui.Text(c, fmt.Sprintf("📎%d", n)).Font(k.metaFace()).FontSize(10).TextColor(k.Muted).NoWrap().Shrink(0)
				}
			})
		})
	})
}
