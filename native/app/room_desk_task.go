package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A task on the desk: its one card in the conversation (where it was handed
// off, always its latest state), the decision a waiting task asks for, and the
// same task again in the capsule's views.

// roomTaskCard is the task's card in the thread: who works on it, its state, the
// lines it came from, and by state the question, the version to review, the
// artifact, why it failed, or who closed it.
func (s *Store) roomTaskCard(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, e roomFeedEntry, inner float32, may bool) {
	t := e.Task
	stateWords, stateBg, stateFg := deskTaskState(p, words, t.State)
	name := shownOr(t.AgentName, roomAgentName(f.Agents, t.AgentID))
	card := ui.Column(c.Key("task-"+t.ID)).Width(inner).Padding(12, 14).Gap(8).Radius(p.R(16)).Background(p.Surface).Border(1, p.Divider).
		BorderWidth(1, 1, 1, 4).BorderColor(p.Agent).Role(ui.RoleArticle).Label(name + ", " + stateWords + ": " + roomTaskTitle(t))
	s.roomDeskLineFrame(c, p, e.Msg.ID, false, card).Children(func() {
		ui.Row(c).Width(inner - 28).Gap(8).AlignItems(ui.Center).Children(func() {
			deskCoin(c, p, name, true, 26)
			ui.Text(c, name).Font(Sans).FontSize(14).FontWeight(700).TextColor(p.AgentText).SingleLine().Grow(1).MinWidth(0)
			if v := roomLatestVersion(t); v != nil {
				deskChip(c, p, fmt.Sprintf(words.Version, v.Number), p.CoralBg, p.CoralText)
			}
			deskChip(c, p, stateWords, stateBg, stateFg).Role(ui.RoleStatus)
		})
		meta := ""
		if t.RequestedBy != "" {
			meta = fmt.Sprintf(words.Steps, t.RequestedBy) + " · "
		}
		meta += roomDeskTime(e.Msg.At, time.Now())
		deskText(c, meta, 11.5, p.Soft)
		if t.Instruction != "" {
			deskText(c, t.Instruction, 14, p.Ink).Width(inner - 28)
		}
		if t.Expected != "" {
			deskText(c, words.Expect+": "+t.Expected, 12.5, p.Soft).Width(inner - 28)
		}
		s.roomTaskSources(c, p, words, f, t, inner-28)
		s.roomTaskBody(c, p, words, key, room, f, t, inner-28, may)
	})
}

// roomTaskSources is the lines a task came from, each a way back to it.
func (s *Store) roomTaskSources(c *ui.Context, p deskInk, words *roomDeskWords, f roomDeskFacts, t *source.RoomTask, inner float32) {
	if len(t.SourceIDs) == 0 {
		steadyGap(c)
		return
	}
	ui.Column(c).Width(inner).Gap(4).Children(func() {
		deskText(c, words.From+" · "+fmt.Sprintf(words.Ideas, len(t.SourceIDs)), 11.5, p.Soft)
		for _, id := range t.SourceIDs {
			m, ok := f.ByID[id]
			text := words.Gone
			if ok {
				text = "@" + m.Author.Username + ": " + shownWords(m.Text)
			}
			sid := id
			b := ui.Row(c).Key(fmt.Sprintf("task-%s-src-%d", t.ID, id)).Width(inner).MinHeight(min(p.Tap, 32)).Padding(4, 10).Radius(p.R(10)).Background(p.Bg).
				AlignItems(ui.Center).Role(ui.RoleLink).Label(words.Jump + ": " + text)
			tapButton(b, p.Soft, 10, !ok, func() { s.roomDeskJump(sid, p.Phone) }).Children(func() {
				deskText(c, "↖ "+text, 12.5, p.Ink).SingleLine()
			})
		}
	})
}

// roomTaskBody is what the task's state asks for.
func (s *Store) roomTaskBody(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, t *source.RoomTask, inner float32, may bool) {
	switch t.State {
	case taskWaitingInput, taskWaitingReview:
		s.roomDeskDecision(c, p, words, key, room, t, inner, may)
	case taskFailed:
		ui.Column(c).Width(inner).Gap(6).Children(func() {
			deskText(c, fmt.Sprintf(words.StepFailed, shownOr(t.Error, words.State[taskFailed])), 13, p.Danger).Width(inner)
			s.roomDecideRow(c, p, words, key, room, t, inner, may, []roomDecideButton{{"retry", words.RetryTask, btnPrimary}})
		})
	default:
		steadyGap(c)
	}
	if v := roomLatestVersion(t); v != nil && t.State != taskWaitingReview {
		s.roomArtifactPeek(c, p, words, key, room, t, v, inner, may)
	} else if t.State == taskWaitingReview {
		if v := roomLatestVersion(t); v != nil {
			s.roomArtifactPeek(c, p, words, key, room, t, v, inner, false)
		}
	}
	if r := t.Resolution; r != nil {
		line := fmt.Sprintf(words.Handled, "@"+r.By, shownOr(words.Decision[r.Decision], r.Decision), roomDeskTime(r.At, time.Now()))
		deskText(c, "✓ "+line, 12, p.Soft).Role(ui.RoleStatus)
	}
}

// roomArtifactPeek is the task's newest version as a card: its name and first lines, Open, and on a
// finished task Keep editing and Accept.
func (s *Store) roomArtifactPeek(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, t *source.RoomTask, v *source.RoomTaskVersion, inner float32, act bool) {
	d := &s.rdesk
	ui.Column(c).Key("task-"+t.ID+"-peek").Width(inner).Padding(10, 12).Gap(6).Radius(p.R(12)).Background(p.CoralBg).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, "✦ "+roomTaskTitle(t)+" "+fmt.Sprintf(words.Version, v.Number)).Font(Sans).FontSize(13).FontWeight(700).TextColor(p.CoralText).SingleLine()
		})
		deskText(c, roomPeekLines(v.Text, 5), 13, p.Ink).Width(inner - 24).MaxLines(5)
		ui.Row(c).Gap(6).Wrap().Children(func() {
			id := t.ID
			deskButton(c, p, "task-"+id+"-open", words.Open, btnCoral, false, func() { d.open, d.tab, d.pick = true, deskArtifacts, id })
			if act && t.State == taskDone {
				deskButton(c, p, "task-"+id+"-edit", words.Edit, btnQuiet, false, func() { s.roomReviseOpen(id) })
				if t.Resolution == nil || t.Resolution.Decision != "accept" {
					s.roomDecideRow(c, p, words, key, room, t, inner, true, []roomDecideButton{{"accept", words.Accept, btnPrimary}})
				}
			}
		})
		if act && d.revise[t.ID] {
			s.roomReviseBox(c, p, words, key, room, t, inner-24)
		}
	})
}

// roomPeekLines is the first n lines of a text.
func roomPeekLines(text string, n int) string {
	lines := strings.SplitN(strings.TrimSpace(text), "\n", n+1)
	if len(lines) > n {
		return strings.Join(lines[:n], "\n") + "\n…"
	}
	return strings.Join(lines, "\n")
}

func (s *Store) roomReviseOpen(id string) {
	d := &s.rdesk
	if d.revise == nil {
		d.revise = map[string]bool{}
	}
	d.revise[id] = !d.revise[id]
}

// roomDecideButton is one decision's press.
type roomDecideButton struct{ decision, label, kind string }

// roomDecideRow is a row of decisions on t; one on its way holds them all, a refusal says why with a retry.
func (s *Store) roomDecideRow(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, t *source.RoomTask, inner float32, may bool, buttons []roomDecideButton) {
	d := &s.rdesk
	if !may {
		deskText(c, strings.Replace(words.NoPermission, "%s", room.Owner, 1), 12.5, p.Soft).Width(inner)
		return
	}
	pend := d.decide[roomDecideKey(t)]
	busy := pend != nil && pend.busy
	ui.Row(c).Gap(6).Wrap().Children(func() {
		for _, b := range buttons {
			b := b
			label := b.label
			if busy && pend.action.Decision == b.decision {
				label = words.Submitting
			}
			deskButton(c, p, "task-"+t.ID+"-"+b.decision, label, b.kind, busy, func() {
				if b.decision == "revise" {
					s.roomReviseOpen(t.ID) // a change request needs its words first
					return
				}
				s.roomDeskDecide(key, t, b.decision, "")
			}).Busy(busy && pend.action.Decision == b.decision)
		}
	})
	if pend != nil && pend.err != "" && !busy {
		ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Center).Children(func() {
			deskText(c, roomDeskSentence(pend.err, room.Owner, words), 12.5, p.Danger).Grow(1).MinWidth(0).Role(ui.RoleStatus)
			a := pend.action
			deskButton(c, p, "task-"+t.ID+"-again", words.Retry, btnQuiet, false, func() { s.roomDeskDecide(key, t, a.Decision, a.Text) })
		})
	}
}

// roomDeskDecision is a waiting task's ask, in the thread and in the capsule's
// Waiting view alike: who asks, who decides, what happens next, and the answer.
func (s *Store) roomDeskDecision(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, t *source.RoomTask, inner float32, may bool) {
	d := &s.rdesk
	name := shownOr(t.AgentName, "agent")
	ui.Column(c).Key("task-"+t.ID+"-ask").Width(inner).Padding(10, 12).Gap(8).Radius(p.R(12)).Background(p.Bg).Border(1, p.Coral).
		Role(ui.RoleGroup).Label(fmt.Sprintf(words.Asks, name)).Children(func() {
		ui.Text(c, "● "+fmt.Sprintf(words.Asks, name)).Font(Sans).FontSize(12).FontWeight(700).TextColor(p.CoralText)
		question := ""
		if t.Question != nil {
			question = t.Question.Text
		}
		if t.State == taskWaitingReview && question == "" {
			if v := roomLatestVersion(t); v != nil {
				question = roomTaskTitle(t) + " " + fmt.Sprintf(words.Version, v.Number)
			}
		}
		if question != "" {
			deskText(c, question, 14.5, p.Ink).Width(inner - 24).FontWeight(600)
		}
		decides := words.Decides
		if !room.Collab {
			decides = "@" + room.Owner
		}
		next := words.NextInput
		if t.State == taskWaitingReview {
			next = words.NextReview + " " + words.AcceptIsNotPublish
		}
		deskText(c, decides+" · "+words.Next+": "+next, 12, p.Soft).Width(inner - 24)
		if t.State == taskWaitingInput {
			var opts []roomDecideButton
			if t.Question != nil {
				for _, o := range t.Question.Options {
					opts = append(opts, roomDecideButton{"answer:" + o, o, btnAgent})
				}
			}
			s.roomAnswerRow(c, p, words, key, room, t, inner-24, may, opts)
			return
		}
		s.roomDecideRow(c, p, words, key, room, t, inner-24, may, []roomDecideButton{
			{"accept", words.Accept, btnPrimary}, {"revise", words.Revise, btnQuiet}, {"stop", words.NotNow, btnQuiet}})
		if may && d.revise[t.ID] {
			s.roomReviseBox(c, p, words, key, room, t, inner-24)
		}
	})
}

// roomAnswerRow is a question's options and its own answer box.
func (s *Store) roomAnswerRow(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, t *source.RoomTask, inner float32, may bool, opts []roomDecideButton) {
	d := &s.rdesk
	if !may {
		deskText(c, strings.Replace(words.NoPermission, "%s", room.Owner, 1), 12.5, p.Soft).Width(inner)
		return
	}
	pend := d.decide[roomDecideKey(t)]
	busy := pend != nil && pend.busy
	ui.Row(c).Gap(6).Wrap().Role(ui.RoleGroup).Label(words.Answer).Children(func() {
		for _, o := range opts {
			text := strings.TrimPrefix(o.decision, "answer:")
			label := o.label
			if busy && pend.action.Text == text {
				label = words.Submitting
			}
			deskButton(c, p, "task-"+t.ID+"-opt-"+text, label, btnAgent, busy, func() { s.roomDeskDecide(key, t, "answer", text) })
		}
	})
	typed := d.typedOf(t.ID)
	ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Center).Children(func() {
		send := func() {
			if strings.TrimSpace(*typed) != "" {
				s.roomDeskDecide(key, t, "answer", *typed)
			}
		}
		deskField(c, p, "task-"+t.ID+"-answer", words.Answer, words.AnswerHint, typed, false).Grow(1).MinWidth(0).Disabled(busy).OnSubmit(send)
		deskButton(c, p, "task-"+t.ID+"-answer-send", words.SendAnswer, btnPrimary, busy || strings.TrimSpace(*typed) == "", send)
	})
	if pend != nil && pend.err != "" && !busy {
		a := pend.action
		ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Center).Children(func() {
			deskText(c, roomDeskSentence(pend.err, room.Owner, words), 12.5, p.Danger).Grow(1).MinWidth(0).Role(ui.RoleStatus)
			deskButton(c, p, "task-"+t.ID+"-again", words.Retry, btnQuiet, false, func() { s.roomDeskDecide(key, t, a.Decision, a.Text) })
		})
	}
}

// roomReviseBox is a change request's words, sent as revise.
func (s *Store) roomReviseBox(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, t *source.RoomTask, inner float32) {
	d := &s.rdesk
	typed := d.typedOf("rev:" + t.ID)
	pend := d.decide[roomDecideKey(t)]
	busy := pend != nil && pend.busy
	ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Center).Children(func() {
		send := func() {
			if strings.TrimSpace(*typed) != "" {
				s.roomDeskDecide(key, t, "revise", *typed)
				d.revise[t.ID] = false
			}
		}
		deskField(c, p, "task-"+t.ID+"-revise", words.Revise, words.ReviseHint, typed, false).Grow(1).MinWidth(0).Disabled(busy).OnSubmit(send).AutoFocus()
		deskButton(c, p, "task-"+t.ID+"-revise-send", words.SendAnswer, btnPrimary, busy || strings.TrimSpace(*typed) == "", send)
	})
}
