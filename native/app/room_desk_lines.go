package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A line of the room on the desk, and the hand-off preview over the box.

// roomDeskMarkFor is how long a line brought into view stays marked.
const roomDeskMarkFor = 2500 * time.Millisecond

// roomDeskLineFrame is a line's place in the conversation: brought into view
// when it is the jump, marked a moment after, and chosen lines tinted.
func (s *Store) roomDeskLineFrame(c *ui.Context, p deskInk, id int64, chosen bool, el ui.Element) ui.Element {
	d := &s.rdesk
	if chosen {
		el = el.Background(p.CoralBg).BorderWidth(0, 0, 0, 3).BorderColor(p.Coral)
	}
	if d.jump == id {
		d.jump, d.mark, d.markAt = 0, id, time.Now()
		el = el.ScrollIntoView()
	}
	if d.mark == id {
		if since := time.Since(d.markAt); since < roomDeskMarkFor {
			el = el.Border(2, p.Focus)
			c.After(roomDeskMarkFor - since)
		} else {
			d.mark = 0
		}
	}
	return el
}

// roomDeskLine is one line: who said it and when, what it answers, its words,
// the tasks made from it, and what can be done with it (choose, reply, hand to an agent).
func (s *Store) roomDeskLine(c *ui.Context, p deskInk, words *roomDeskWords, room source.ChatRoomNow, f roomDeskFacts, m source.RoomMessage, inner float32, may, closed bool) {
	d := &s.rdesk
	agent := m.Author.Role == "agent"
	selectable := roomSelectable(m) && !closed
	chosen := d.isSelected(m.ID)
	who := "@" + m.Author.Username
	if agent {
		who = shownOr(m.Author.Username, room.AgentName)
	}
	when := roomDeskTime(m.At, time.Now())
	label := who + ", " + when + ": " + m.Text
	if chosen {
		label = words.Chosen + ". " + label
	}
	row := ui.Row(c.Key(fmt.Sprintf("line-%d", m.ID))).Width(inner).Padding(8, 8).Gap(10).Radius(p.R(14)).AlignItems(ui.Start).
		Role(ui.RoleListItem).Label(label)
	if agent {
		row = row.Background(p.AgentBg)
	}
	s.roomDeskLineFrame(c, p, m.ID, chosen, row).Children(func() {
		deskCoin(c, p, m.Author.Username, agent, 30)
		ui.Column(c).Grow(1).MinWidth(0).Gap(4).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Wrap().Children(func() {
				col := p.Ink
				if agent {
					col = p.AgentText
				}
				ui.Text(c, who).Font(Sans).FontSize(13).FontWeight(700).TextColor(col).NoWrap()
				ui.Text(c, when).Font(Sans).FontSize(11.5).TextColor(p.Soft).NoWrap()
				if m.Thought {
					deskChip(c, p, "✦ "+words.Idea, p.CoralBg, p.CoralText)
				}
				if chosen {
					deskChip(c, p, "✓ "+words.Chosen, p.Coral, p.OnAction)
				}
			})
			if parent, ok := f.ByID[m.ReplyTo]; ok && m.ReplyTo > 0 {
				pid := parent.ID
				q := ui.Row(c).Key(fmt.Sprintf("line-%d-reply", m.ID)).Padding(4, 8).Radius(p.R(8)).Background(p.Bg).Border(1, p.Divider).
					Role(ui.RoleLink).Label(words.Jump)
				tapButton(q, p.Soft, 8, false, func() { s.roomDeskJump(pid, p.Phone) }).Children(func() {
					deskText(c, "↩ @"+parent.Author.Username+": "+shownWords(parent.Text), 12, p.Soft).SingleLine()
				})
			} else {
				steadyGap(c)
			}
			deskText(c, m.Text, 14, p.Ink).Width(inner - 56).Selectable()
			for _, tid := range f.TasksFrom[m.ID] {
				t := f.Tasks[tid]
				at := f.TaskAt[tid]
				text := fmt.Sprintf(words.TaskFrom, roomTaskTitle(t))
				b := ui.Row(c).Key("line-"+itoa(int(m.ID))+"-task-"+tid).Padding(4, 10).Radius(p.R(999)).Background(p.AgentBg).
					Role(ui.RoleLink).Label(text)
				tapButton(b, p.AgentText, 999, false, func() { s.roomDeskJump(at, p.Phone) }).Children(func() {
					ui.Text(c, "→ "+text).Font(Sans).FontSize(12).FontWeight(600).TextColor(p.AgentText).SingleLine()
				})
			}
			if closed {
				return
			}
			ui.Row(c).Gap(6).Wrap().Children(func() {
				id := m.ID
				if selectable {
					word := words.Choose
					if chosen {
						word = words.Chosen
					}
					b := deskButton(c, p, fmt.Sprintf("line-%d-choose", id), map[bool]string{true: "☑ ", false: "☐ "}[chosen]+word, btnQuiet, false,
						func() { d.toggle(id) }).Role(ui.RoleCheckBox).Checked(chosen)
					_ = b
				}
				deskButton(c, p, fmt.Sprintf("line-%d-reply", id), "↩ "+words.Reply, btnQuiet, false, func() { d.replyTo = id })
				if selectable && may {
					deskButton(c, p, fmt.Sprintf("line-%d-hand", id), "✦ "+words.HandTo, btnAgent, false, func() { s.roomDeskOpenSend(room, f, id) })
				}
			})
		})
	})
}

// roomTaskTitle is a task's name as the desk says it: its ask, else what it should make.
func roomTaskTitle(t *source.RoomTask) string {
	if t == nil {
		return ""
	}
	return shownWords(shownOr(strings.TrimSpace(t.Instruction), shownOr(strings.TrimSpace(t.Expected), t.AgentName)))
}

// roomDeskSendSheet is the light preview before a hand-off: the quoted lines and
// who said them (each can be left out), the agent, one more sentence, the result
// expected and who will see it; Start making sends it once.
func (s *Store) roomDeskSendSheet(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, w, h float32) {
	d := &s.rdesk
	send := d.send
	busy := send.pending.busy
	dismiss := func() {
		if !busy {
			d.send = nil
		}
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(5).Background(p.Scrim).OnClick(dismiss)
	pad := float32(16)
	inner := w - 2*pad
	sheet := ui.Column(c).Key("room-send").Absolute().Left(0).Bottom(0).Width(w).MaxHeight(h*0.9).ZIndex(6).Background(p.Bg).Radius(p.R(20), p.R(20), p.R(0), p.R(0)).Shadow(0, -8, 24, 0, p.K.shadow(p.Lift)) // round: branded bottom sheet.
	sheet.Role(ui.RoleDialog).Label(words.PreviewTitle).OnClick(func() {}).Children(func() {
		ui.Row(c).Width(w).Padding(14, pad, 6, pad).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, "✦ "+words.PreviewTitle).Font(Sans).FontSize(16).FontWeight(700).TextColor(p.Ink).Grow(1)
			deskButton(c, p, "room-send-close", "×", btnQuiet, busy, dismiss).Label(words.Close).Padding(0, 0)
		})
		ui.Scroll(c).Width(w).Grow(1).MinHeight(0).Vertical().Children(func() {
			ui.Column(c).Width(w).Padding(4, pad, 12, pad).Gap(12).Children(func() {
				deskText(c, words.Quoted, 12, p.Soft)
				for _, id := range send.sources {
					m, ok := f.ByID[id]
					sid := id
					ui.Row(c).Key(fmt.Sprintf("send-src-%d", id)).Width(inner).Padding(8, 10).Gap(8).Radius(p.R(12)).Background(p.Surface).Border(1, p.Divider).
						AlignItems(ui.Center).Children(func() {
						if !ok {
							deskText(c, words.Gone, 13, p.Soft).Grow(1)
						} else {
							deskCoin(c, p, m.Author.Username, false, 24)
							ui.Column(c).Grow(1).MinWidth(0).Children(func() {
								ui.Text(c, "@"+m.Author.Username).Font(Sans).FontSize(12).FontWeight(700).TextColor(p.Ink)
								deskText(c, "“"+m.Text+"”", 13.5, p.Ink).Width(inner - 130)
							})
						}
						deskButton(c, p, fmt.Sprintf("send-src-%d-out", sid), words.Remove, btnQuiet, busy || len(send.sources) == 1, func() {
							var kept []int64
							for _, one := range send.sources {
								if one != sid {
									kept = append(kept, one)
								}
							}
							send.sources = kept
						})
					})
				}
				deskText(c, words.Agent, 12, p.Soft)
				if len(f.Agents) == 0 {
					deskText(c, words.NoAgents, 13, p.Soft)
				}
				ui.Row(c).Width(inner).Gap(8).Wrap().Role(ui.RoleRadioGroup).Label(words.Agent).Children(func() {
					for _, a := range f.Agents {
						a := a
						on := send.agentID == a.ID
						label := a.Name
						if a.Status != "" {
							label += " · " + a.Status
						}
						kind := btnQuiet
						if on {
							kind = btnAgent
							label = "✓ " + label
						}
						deskButton(c, p, "send-agent-"+shownOr(a.ID, a.Name), label, kind, busy, func() { send.agentID = a.ID }).
							Role(ui.RoleRadio).AccessSelected(on).Checked(on)
					}
				})
				deskText(c, words.What, 12, p.Soft)
				deskField(c, p, "send-what", words.What, words.WhatHint, &send.instruction, false).Width(inner).Disabled(busy)
				deskText(c, words.Expect, 12, p.Soft)
				deskField(c, p, "send-expect", words.Expect, words.ExpectHint, &send.expected, false).Width(inner).Disabled(busy)
				deskText(c, "👁 "+fmt.Sprintf(words.VisibleTo, room.Workspace), 12, p.Soft)
			})
		})
		ui.Column(c).Width(w).Padding(8, pad, 16, pad).Gap(6).BorderWidth(1, 0, 0, 0).BorderColor(p.Divider).Children(func() {
			if e := send.pending.err; e != "" && !busy {
				deskText(c, roomDeskSentence(e, room.Owner, words), 12.5, p.Danger).Width(inner).Role(ui.RoleStatus)
			} else {
				steadyGap(c)
			}
			label := "✦ " + words.Start
			if busy {
				label = words.Submitting
			}
			deskButton(c, p, "room-send-start", label, btnPrimary, busy || len(send.sources) == 0, func() { s.roomDeskStart(key, f.Agents) }).
				Width(inner).Busy(busy)
		})
	})
}
