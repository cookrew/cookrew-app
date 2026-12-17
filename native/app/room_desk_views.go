package app

import (
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The capsule's views beside the conversation: the room's artifacts (and one
// open, its versions compared), its agents and what each is doing, and what
// waits for a person. Pressing their way back returns to the conversation as it
// was left: its draft, its chosen lines and its scroll are the desk's.

// roomDeskContext draws the open view in a column w × h.
func (s *Store) roomDeskContext(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, w, h float32) {
	d := &s.rdesk
	pad := float32(16)
	inner := w - 2*pad
	may := s.roomDeskMayAct(room) && room.State != "ended"
	ui.Row(c).Width(w).Height(52).Padding(0, pad).Gap(8).AlignItems(ui.Center).Children(func() {
		if d.tab == deskArtifacts && d.pick != "" {
			deskButton(c, p, "ctx-back", "‹", btnQuiet, false, func() { d.pick = "" }).Label(words.Artifacts).Padding(0, 0)
		} else {
			steadyGap(c)
		}
		ui.Text(c, roomDeskTabName(words, d.tab)).Font(Sans).FontSize(16).FontWeight(700).TextColor(p.Ink).Grow(1).Role(ui.RoleHeading)
		deskButton(c, p, "ctx-close", "×", btnQuiet, false, func() { d.tab, d.pick = deskChat, "" }).Label(words.BackToChat).Padding(0, 0)
	})
	ui.Box(c).Width(w).Height(1).Background(p.Divider)
	ui.Scroll(c).Key("ctx-" + d.tab).Width(w).Grow(1).MinHeight(0).Vertical().TrackScroll(d.scrollOf(d.tab + d.pick)).Children(func() {
		ui.Column(c).Width(w).Padding(12, pad, 24, pad).Gap(12).Children(func() {
			switch d.tab {
			case deskArtifacts:
				if t := f.Tasks[d.pick]; t != nil && len(t.Versions) > 0 {
					s.roomArtifactView(c, p, words, key, room, f, t, inner, may)
					return
				}
				d.pick = ""
				s.roomArtifactList(c, p, words, f, inner)
			case deskAgents:
				s.roomAgentsView(c, p, words, key, room, f, inner, may)
			case deskReview:
				if len(f.Waiting) == 0 {
					deskText(c, words.ReviewEmpty, 13.5, p.Soft).Width(inner)
				}
				for _, t := range f.Waiting {
					s.roomTaskCard(c, p, words, key, room, f, roomFeedEntry{Msg: f.ByID[f.TaskAt[t.ID]], Task: t}, inner, may)
				}
			}
		})
	})
}

// roomArtifactList is every artifact of the room: its name, version, maker, sources and state.
func (s *Store) roomArtifactList(c *ui.Context, p deskInk, words *roomDeskWords, f roomDeskFacts, inner float32) {
	d := &s.rdesk
	if len(f.Artifacts) == 0 {
		ui.Column(c).Width(inner).Padding(24, 8).Gap(10).AlignItems(ui.Center).Children(func() {
			ui.Text(c, "✦").Font(Sans).FontSize(28).TextColor(p.Coral)
			deskText(c, words.ArtifactsEmpty, 14, p.Soft).Width(inner - 16)
		})
		return
	}
	for _, t := range f.Artifacts {
		t := t
		v := roomLatestVersion(t)
		stateWords, bg, fg := deskTaskState(p, words, t.State)
		title := roomTaskTitle(t)
		b := ui.Column(c).Key("art-"+t.ID).Width(inner).Padding(12, 14).Gap(6).Radius(p.R(14)).Background(p.Bg).Border(1, p.Divider).
			Role(ui.RoleButton).Label(title + " " + fmt.Sprintf(words.Version, v.Number) + ", " + stateWords).Focusable().FocusRingColor(p.Focus)
		tapButton(b, p.Ink, 14, false, func() { d.pick = t.ID }).Children(func() {
			ui.Row(c).Width(inner - 28).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "✦ "+title).Font(Sans).FontSize(14).FontWeight(700).TextColor(p.Ink).SingleLine().Grow(1).MinWidth(0)
				deskChip(c, p, fmt.Sprintf(words.Version, v.Number), p.CoralBg, p.CoralText)
			})
			ui.Row(c).Gap(6).AlignItems(ui.Center).Wrap().Children(func() {
				deskText(c, fmt.Sprintf(words.By, shownOr(t.AgentName, "agent"))+" · "+words.From+" "+fmt.Sprintf(words.Ideas, len(t.SourceIDs)), 12, p.Soft)
				deskChip(c, p, stateWords, bg, fg)
			})
		})
	}
}

// roomArtifactView is one artifact open: its versions, the one shown (or its
// change from the one before), its sources, and the decisions it may take.
func (s *Store) roomArtifactView(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, t *source.RoomTask, inner float32, may bool) {
	d := &s.rdesk
	if d.version == nil {
		d.version, d.compare = map[string]int{}, map[string]bool{}
	}
	versions := roomVersionsSorted(t)
	v := roomVersion(t, d.version[t.ID])
	stateWords, bg, fg := deskTaskState(p, words, t.State)
	ui.Text(c, "✦ "+roomTaskTitle(t)).Font(Sans).FontSize(17).FontWeight(700).TextColor(p.Ink).Width(inner)
	ui.Row(c).Width(inner).Gap(6).Wrap().AlignItems(ui.Center).Children(func() {
		deskText(c, fmt.Sprintf(words.By, shownOr(t.AgentName, "agent")), 12, p.Soft)
		deskChip(c, p, stateWords, bg, fg)
	})
	ui.Row(c).Width(inner).Gap(6).Wrap().Role(ui.RoleTabList).Label(words.Artifacts).Children(func() {
		for _, one := range versions {
			n := one.Number
			on := n == v.Number
			kind := btnQuiet
			if on {
				kind = btnCoral
			}
			deskButton(c, p, fmt.Sprintf("art-%s-v%d", t.ID, n), fmt.Sprintf(words.Version, n)+" · "+roomDeskTime(one.At, time.Now()), kind, false,
				func() { d.version[t.ID] = n }).Role(ui.RoleTab).AccessSelected(on)
		}
	})
	var prev *source.RoomTaskVersion
	for i := range versions {
		if versions[i].Number < v.Number {
			prev = &versions[i]
		}
	}
	if prev != nil {
		on := d.compare[t.ID]
		label := fmt.Sprintf(words.Compare, prev.Number)
		deskButton(c, p, "art-"+t.ID+"-compare", map[bool]string{true: "☑ ", false: "☐ "}[on]+label, btnQuiet, false,
			func() { d.compare[t.ID] = !on }).Role(ui.RoleSwitch).Checked(on)
	} else {
		steadyGap(c)
	}
	ui.Column(c).Key("art-"+t.ID+"-text").Width(inner).Padding(12, 14).Gap(2).Radius(p.R(12)).Background(p.Bg).Border(1, p.Divider).Selectable().Children(func() {
		if prev != nil && d.compare[t.ID] {
			for _, line := range roomDiff(prev.Text, v.Text) {
				mark, col, fill := "  ", p.Ink, ui.Color{}
				switch line.Op {
				case -1:
					mark, col, fill = "− ", p.Danger, p.DangerBg
				case 1:
					mark, col, fill = "+ ", p.AgentText, p.AgentBg
				}
				ui.Box(c).Width(inner - 28).Background(fill).Radius(p.R(4)).Children(func() {
					ui.Text(c, mark+line.Text).Font(Mono).FontSize(12.5).LineHeight(1.5).TextColor(col).Width(inner - 28)
				})
			}
			return
		}
		deskText(c, v.Text, 14, p.Ink).Width(inner - 28)
	})
	s.roomTaskSources(c, p, words, f, t, inner)
	switch {
	case t.State == taskWaitingReview:
		s.roomDeskDecision(c, p, words, key, room, t, inner, may)
	case t.State == taskDone && may:
		ui.Row(c).Gap(6).Wrap().Children(func() {
			deskButton(c, p, "art-"+t.ID+"-edit", words.Edit, btnQuiet, false, func() { s.roomReviseOpen(t.ID) })
			if t.Resolution == nil || t.Resolution.Decision != "accept" {
				s.roomDecideRow(c, p, words, key, room, t, inner, may, []roomDecideButton{{"accept", words.Accept, btnPrimary}})
			}
		})
		if d.revise[t.ID] {
			s.roomReviseBox(c, p, words, key, room, t, inner)
		}
	default:
		steadyGap(c)
	}
	if r := t.Resolution; r != nil {
		deskText(c, "✓ "+fmt.Sprintf(words.Handled, "@"+r.By, shownOr(words.Decision[r.Decision], r.Decision), roomDeskTime(r.At, time.Now())), 12, p.Soft)
	}
	deskText(c, words.AcceptIsNotPublish, 11.5, p.Soft)
}

// roomAgentsView is who works here and on what: each task's state, where it is
// stuck, the way back to its lines and its artifact, and what may be done.
func (s *Store) roomAgentsView(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, inner float32, may bool) {
	d := &s.rdesk
	if len(f.Agents) == 0 {
		deskText(c, words.NoAgents, 13.5, p.Soft).Width(inner)
	}
	working := false
	for _, a := range f.Agents {
		a := a
		ui.Column(c).Key("agent-"+shownOr(a.ID, a.Name)).Width(inner).Padding(12, 14).Gap(8).Radius(p.R(14)).Background(p.Bg).Border(1, p.Divider).
			Role(ui.RoleGroup).Label(a.Name).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				deskCoin(c, p, a.Name, true, 28)
				ui.Text(c, a.Name).Font(Sans).FontSize(14).FontWeight(700).TextColor(p.AgentText)
				if a.Status != "" {
					deskChip(c, p, a.Status, p.AgentBg, p.AgentText)
				}
			})
			for _, id := range f.Order {
				t := f.Tasks[id]
				if (a.ID != "" && t.AgentID != a.ID) || (a.ID == "" && t.AgentName != a.Name) {
					continue
				}
				working = true
				s.roomAgentTask(c, p, words, key, room, f, t, inner-28, may)
			}
		})
	}
	if !working && len(f.Agents) > 0 {
		deskText(c, words.AgentsEmpty, 13, p.Soft).Width(inner)
	}
	_ = d
}

// roomAgentTask is one task under its agent.
func (s *Store) roomAgentTask(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, t *source.RoomTask, inner float32, may bool) {
	d := &s.rdesk
	stateWords, bg, fg := deskTaskState(p, words, t.State)
	ui.Column(c).Key("agent-task-"+t.ID).Width(inner).Padding(10, 12).Gap(6).Radius(p.R(12)).Background(p.Surface).Children(func() {
		ui.Row(c).Width(inner - 24).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, roomTaskTitle(t)).Font(Sans).FontSize(13.5).FontWeight(600).TextColor(p.Ink).SingleLine().Grow(1).MinWidth(0)
			deskChip(c, p, stateWords, bg, fg)
		})
		switch {
		case t.State == taskFailed:
			deskText(c, fmt.Sprintf(words.StepFailed, shownOr(t.Error, stateWords)), 12.5, p.Danger).Width(inner - 24)
		case roomTaskWaiting(t) && t.Question != nil:
			deskText(c, fmt.Sprintf(words.StepFailed, t.Question.Text), 12.5, p.CoralText).Width(inner - 24)
		}
		ui.Row(c).Gap(6).Wrap().Children(func() {
			if at := f.TaskAt[t.ID]; at > 0 {
				deskButton(c, p, "agent-task-"+t.ID+"-jump", words.Jump, btnQuiet, false, func() {
					if len(t.SourceIDs) > 0 {
						s.roomDeskJump(t.SourceIDs[0], p.Phone)
					} else {
						s.roomDeskJump(at, p.Phone)
					}
				})
			}
			if len(t.Versions) > 0 {
				id := t.ID
				deskButton(c, p, "agent-task-"+t.ID+"-art", words.OpenArtifact, btnCoral, false, func() { d.tab, d.pick = deskArtifacts, id })
			}
			if roomTaskWaiting(t) {
				deskButton(c, p, "agent-task-"+t.ID+"-review", words.Waiting, btnCoral, false, func() { d.tab = deskReview })
			}
		})
		if !may {
			return
		}
		switch t.State {
		case taskQueued, taskRunning, taskWaitingInput:
			s.roomDecideRow(c, p, words, key, room, t, inner-24, may, []roomDecideButton{{"stop", words.Stop, btnDanger}})
			typed := d.typedOf("ctx:" + t.ID)
			pend := d.decide[roomDecideKey(t)]
			busy := pend != nil && pend.busy
			ui.Row(c).Width(inner - 24).Gap(6).AlignItems(ui.Center).Children(func() {
				send := func() {
					if text := *typed; text != "" {
						s.roomDeskDecide(key, t, "revise", text)
						*typed = ""
					}
				}
				deskField(c, p, "agent-task-"+t.ID+"-ctx", words.AddContext, words.AddContextHint, typed, false).Grow(1).MinWidth(0).Disabled(busy).OnSubmit(send)
				deskButton(c, p, "agent-task-"+t.ID+"-ctx-send", words.AddContext, btnQuiet, busy || *typed == "", send)
			})
		case taskFailed:
			s.roomDecideRow(c, p, words, key, room, t, inner-24, may, []roomDecideButton{{"retry", words.RetryTask, btnPrimary}})
		}
	})
}
