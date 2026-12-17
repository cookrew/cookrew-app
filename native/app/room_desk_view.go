package app

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The room desk, drawn over the Store's own stage (room_desk.go says what it is).
//
//	desk    the conversation stands at the right (roomDeskChatW) over the
//	        canvas, which stays in view and usable at its left; the capsule's
//	        views open beside the conversation, never over it
//	phone   the conversation fills the screen; the capsule's views rise as a
//	        sheet from the foot, and close back onto the conversation
//
// Closed, the desk is the capsule alone, at the stage's top right.

const (
	roomDeskChatMax = float32(400)
	roomDeskCtxMax  = float32(380)
	roomDeskZ       = 90
	roomHandMS      = 250
	roomHandSay     = 3 * time.Second
)

// roomDeskOpenTab opens the desk on a view: the capsule's two ends switch, a second press returns to the conversation.
func (s *Store) roomDeskOpenTab(tab string) {
	d := &s.rdesk
	if d.open && d.tab == tab && tab != deskChat {
		d.tab = deskChat
		return
	}
	d.open, d.tab = true, tab
}

// roomDeskJump brings a line into the conversation's view and marks it (a phone's sheet closes onto it).
func (s *Store) roomDeskJump(id int64, phone bool) {
	d := &s.rdesk
	d.open, d.jump = true, id
	if phone {
		d.tab = deskChat
	}
}

// roomDeskView draws the desk when this Store stands on a room's page; w × h is the Store's own box.
func (s *Store) roomDeskView(c *ui.Context, k Ink, w, h float32) {
	key, st, ok := s.roomDeskRoom()
	d := &s.rdesk
	if !ok || st.Kind == "none" || (st.Kind != "ready" && !d.open) {
		steadyGap(c)
		return
	}
	if st.Kind == "ready" && !d.opened {
		d.opened, d.open = true, true // the room's conversation is the first thing shown
	}
	if d.tab == "" {
		d.tab = deskChat
	}
	words := roomDeskCopy(c.Locale())
	phone := w <= p6NarrowW
	p := deskInkOf(k, phone)
	f := roomDeskFactsOf(st.Room, st.Messages)
	d.agents = f.Agents
	if s.roomDeskRetry(key, st) {
		c.After(roomDeskRetryEvery)
	}
	if !d.open {
		ui.Row(c).Absolute().Right(14).Top(s.headH() + 12).ZIndex(roomDeskZ).Gap(8).AlignItems(ui.Center).Children(func() {
			s.roomCapsule(c, p, words, f, phone, true)
		})
		return
	}
	if c.Shortcut(0, ui.KeyEscape) {
		switch {
		case d.send != nil && !d.send.pending.busy:
			d.send = nil
		case d.tab != deskChat && d.pick != "":
			d.pick = ""
		case d.tab != deskChat:
			d.tab = deskChat
		default:
			d.open = false
		}
	}
	// Under the Store's own title line, when it draws one (a guest's is the window's).
	top := s.headH()
	h -= top
	chatW, ctxW := w, w
	if !phone {
		chatW = min(roomDeskChatMax, max(320, w*0.42))
		ctxW = min(roomDeskCtxMax, w-chatW-80)
	}
	panel := ui.Column(c).Absolute().Right(0).Top(top).Size(chatW, h).ZIndex(roomDeskZ).Background(p.Bg).BorderWidth(0, 0, 0, 1).BorderColor(p.Divider).Shadow(-8, 0, 24, 0, p.K.shadow(p.Wide)) // round: branded room panel edge.
	panel.Role(ui.RoleGroup).Label(st.Room.Workspace + " · " + words.Room).OnClick(func() {}).
		Children(func() { s.roomDeskChat(c, p, words, key, st, f, chatW, h) })
	if d.tab == deskChat {
		steadyGap(c)
		return
	}
	if phone {
		sheetH := h * 0.84
		ui.Box(c).Absolute().Left(0).Top(top).Size(w, h-sheetH).ZIndex(roomDeskZ + 1).Background(p.Scrim).OnClick(func() { d.tab = deskChat })
		sheet := ui.Column(c).Absolute().Left(0).Bottom(0).Size(w, sheetH).ZIndex(roomDeskZ+2).Background(p.Bg).Radius(p.R(20), p.R(20), p.R(0), p.R(0)).Shadow(0, -8, 24, 0, p.K.shadow(p.Lift)) // round: branded bottom sheet.
		sheet.Role(ui.RoleDialog).Label(roomDeskTabName(words, d.tab)).OnClick(func() {}).
			Children(func() {
				ui.Box(c).Width(w).Height(14).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					ui.Box(c).Size(40, 4).Radius(p.R(2)).Background(p.Divider)
				})
				s.roomDeskContext(c, p, words, key, st.Room, f, w, sheetH-14)
			})
		return
	}
	ui.Column(c).Absolute().Right(chatW).Top(top).Size(ctxW, h).ZIndex(roomDeskZ).Background(p.Surface).BorderWidth(0, 0, 0, 1).BorderColor(p.Divider).
		Role(ui.RoleGroup).Label(roomDeskTabName(words, d.tab)).OnClick(func() {}).
		Children(func() { s.roomDeskContext(c, p, words, key, st.Room, f, ctxW, h) })
}

func roomDeskTabName(w *roomDeskWords, tab string) string {
	switch tab {
	case deskArtifacts:
		return w.Artifacts
	case deskAgents:
		return w.Agents
	case deskReview:
		return w.Waiting
	}
	return w.Room
}

// roomCapsule is the two-ended capsule (✦ Artifacts n | Agents n) and, apart from it, what waits for a person.
func (s *Store) roomCapsule(c *ui.Context, p deskInk, words *roomDeskWords, f roomDeskFacts, phone, closed bool) {
	d := &s.rdesk
	h := max(p.Tap, 36)
	end := func(tab, mark, name string, n int, bg, fg ui.Color, left bool) {
		on := d.open && d.tab == tab
		fill := ui.Color{}
		if on {
			fill = bg
		}
		r := p.R(999)
		r2, r3 := p.R(0), p.R(0)
		if !left {
			r, r2, r3 = p.R(0), p.R(999), p.R(999)
		}
		b := ui.Row(c).Key("capsule-"+tab).Height(h).Padding(0, 14).Gap(6).AlignItems(ui.Center).Background(fill)                                  // round: branded two-ended capsule
		b.Radius(r, r2, r3, p.R(999)).Role(ui.RoleTab).AccessSelected(on).Label(fmt.Sprintf("%s %d", name, n)).Focusable().FocusRingColor(p.Focus) // round: branded capsule end
		tapButton(b, fg, 999, false, func() { s.roomDeskOpenTab(tab) }).Children(func() {
			if mark != "" {
				ui.Text(c, mark).Font(Sans).FontSize(13).TextColor(p.Coral)
			}
			ui.Text(c, name).Font(Sans).FontSize(13).FontWeight(600).TextColor(p.Ink).NoWrap()
			ui.Text(c, itoa(n)).Font(Sans).FontSize(13).FontWeight(700).TextColor(fg).NoWrap()
		})
	}
	capsule := ui.Row(c).Key("capsule").Height(h).Radius(p.R(999)).Background(p.Surface).Border(1, p.Divider).AlignItems(ui.Center).Role(ui.RoleTabList).
		Label(words.Artifacts+" / "+words.Agents).Shadow(0, 2, 8, 0, p.K.shadow(p.Note)) // round: branded capsule shadow
	capsule.Children(func() {
		end(deskArtifacts, "✦", words.Artifacts, len(f.Artifacts), p.CoralBg, p.CoralText, true)
		ui.Box(c).Size(1, h-14).Background(p.Divider)
		end(deskAgents, "", words.Agents, len(f.Agents), p.AgentBg, p.AgentText, false)
	})
	if n := len(f.Waiting); n > 0 {
		on := d.open && d.tab == deskReview
		label := fmt.Sprintf("%s %d", words.Waiting, n)
		b := ui.Row(c).Key("capsule-review").Height(h).Padding(0, 14).Gap(6).Radius(p.R(999)).Background(p.CoralBg).Border(1, p.Coral).AlignItems(ui.Center).
			Role(ui.RoleButton).AccessSelected(on).Label(label).Focusable().FocusRingColor(p.Focus)
		tapButton(b, p.CoralText, 999, false, func() { s.roomDeskOpenTab(deskReview) }).Children(func() {
			ui.Text(c, "●").Font(Sans).FontSize(10).TextColor(p.Coral)
			ui.Text(c, label).Font(Sans).FontSize(13).FontWeight(700).TextColor(p.CoralText).NoWrap()
		})
	} else {
		steadyGap(c)
	}
	if closed {
		b := ui.Box(c).Key("room-open").Height(h).Padding(0, 14).Radius(p.R(999)).Background(p.Action).AlignItems(ui.Center).Justify(ui.Center).
			Role(ui.RoleButton).Label(words.Room).Focusable().FocusRingColor(p.Focus)
		tapButton(b, p.OnAction, 999, false, func() { s.roomDeskOpenTab(deskChat) }).Children(func() {
			ui.Text(c, words.Room).Font(Sans).FontSize(13).FontWeight(700).TextColor(p.OnAction).NoWrap()
		})
	}
}

// roomDeskChat is the conversation's column: its head, the capsule, the lines, the box.
func (s *Store) roomDeskChat(c *ui.Context, p deskInk, words *roomDeskWords, key string, st p7RoomState, f roomDeskFacts, w, h float32) {
	d := &s.rdesk
	room := st.Room
	pad := float32(16)
	if p.Phone {
		pad = 12
	}
	inner := w - 2*pad
	may := s.roomDeskMayAct(room)
	closed := room.State == "ended" || st.Error == "removed" || st.Error == "room_ended"
	// The head: the brand's mark, the room, the members, and the way back to the canvas.
	ui.Row(c).Width(w).Height(56).Padding(0, pad).Gap(10).AlignItems(ui.Center).Children(func() {
		brandSymbol(c, 26)
		ui.Column(c).Grow(1).MinWidth(0).Children(func() {
			ui.Text(c, room.Workspace).Font(Sans).FontSize(15).FontWeight(700).TextColor(p.Ink).SingleLine()
			sub := words.Room + " · @" + room.Owner
			if n := len(room.Members); n > 0 {
				sub += fmt.Sprintf(" · %d", n)
			}
			ui.Text(c, sub).Font(Sans).FontSize(11.5).TextColor(p.Soft).SingleLine()
		})
		if host, dev := s.roomDeskHost(); host != nil {
			deskButton(c, p, "room-members", words.Members, btnQuiet, false, func() { host.p7RoomSheetOpen(dev) })
		} else {
			steadyGap(c)
		}
		deskButton(c, p, "room-close", "×", btnQuiet, false, func() { d.open = false }).Label(words.Close).Padding(0, 0)
	})
	ui.Row(c).Width(w).Padding(0, pad, 10, pad).Gap(8).AlignItems(ui.Center).Wrap().Children(func() {
		s.roomCapsule(c, p, words, f, p.Phone, false)
	})
	ui.Box(c).Width(w).Height(1).Background(p.Divider)
	s.roomDeskNotices(c, p, words, st, inner, pad, may)
	// The lines.
	sc := d.scrollOf(deskChat)
	atFoot := sc.Y >= sc.MaxY-24
	if len(f.Feed) != d.follow {
		if atFoot || d.follow == 0 {
			sc.Y = math.MaxFloat32
		}
		d.follow = len(f.Feed)
	}
	ui.Scroll(c).Key("room-feed").Width(w).Grow(1).MinHeight(0).Vertical().TrackScroll(sc).Role(ui.RoleList).Label(words.Room).Children(func() {
		ui.Column(c).Width(w).Padding(12, pad, 16, pad).Gap(14).Children(func() {
			if st.Kind == "loading" {
				deskText(c, words.Reading, 13, p.Soft)
			} else if len(f.Feed) == 0 {
				deskText(c, words.Empty, 13, p.Soft).Width(inner)
			}
			for _, e := range f.Feed {
				if e.Task != nil {
					s.roomTaskCard(c, p, words, key, room, f, e, inner, may && !closed)
				} else {
					s.roomDeskLine(c, p, words, room, f, e.Msg, inner, may && !closed, closed)
				}
			}
		})
	})
	if len(d.selected) > 0 && !closed {
		s.roomDeskChosenBar(c, p, words, room, f, w, pad, may)
	} else {
		steadyGap(c)
	}
	s.roomDeskComposer(c, p, words, key, room, f, w, pad, closed)
	if d.send != nil {
		s.roomDeskSendSheet(c, p, words, key, room, f, w, h)
	} else {
		steadyGap(c)
	}
	s.roomDeskHanded(c, p, words, w, h)
}

// roomDeskNotices is the column's one line of state: a refusal, the room offline, or what this person may not do.
func (s *Store) roomDeskNotices(c *ui.Context, p deskInk, words *roomDeskWords, st p7RoomState, inner, pad float32, may bool) {
	d := &s.rdesk
	line := ""
	switch {
	case d.said != "":
		line = roomDeskSentence(d.said, st.Room.Owner, words)
	case st.Error != "":
		line = roomDeskSentence(st.Error, st.Room.Owner, words)
	case s.roomDeskOffline():
		line = words.Offline
	case !may:
		line = strings.Replace(words.NoPermission, "%s", st.Room.Owner, 1)
	}
	if line == "" {
		steadyGap(c)
		return
	}
	bg, fg := p.AgentBg, p.AgentText
	if st.Error != "" || d.said != "" {
		bg, fg = p.CoralBg, p.CoralText
	}
	ui.Row(c).Key("room-notice").Width(inner+2*pad).Padding(8, pad).Gap(8).Background(bg).AlignItems(ui.Center).Role(ui.RoleStatus).Label(line).Children(func() {
		deskText(c, line, 12.5, fg).Grow(1).MinWidth(0)
		if d.said != "" {
			deskButton(c, p, "room-notice-ok", "×", btnQuiet, false, func() { d.said = "" }).Label(words.Close).Padding(0, 0)
		}
	})
}

// roomDeskChosenBar is the chosen lines' bar over the box: how many, hand them to an agent, or let them go.
func (s *Store) roomDeskChosenBar(c *ui.Context, p deskInk, words *roomDeskWords, room source.ChatRoomNow, f roomDeskFacts, w, pad float32, may bool) {
	d := &s.rdesk
	ui.Row(c).Key("room-chosen").Width(w).Padding(8, pad).Gap(8).Background(p.CoralBg).AlignItems(ui.Center).Role(ui.RoleToolbar).Children(func() {
		ui.Text(c, "✓ "+fmt.Sprintf(words.Selected, len(d.selected))).Font(Sans).FontSize(13).FontWeight(700).TextColor(p.CoralText).Grow(1)
		deskButton(c, p, "room-chosen-clear", words.ClearPick, btnQuiet, false, func() { d.selected = nil })
		deskButton(c, p, "room-chosen-hand", "✦ "+words.HandTo, btnPrimary, !may, func() { s.roomDeskOpenSend(room, f, 0) })
	})
}

// roomDeskComposer is the box: a line for the room on Enter (never a task), who will see it, and a failed line's retry.
func (s *Store) roomDeskComposer(c *ui.Context, p deskInk, words *roomDeskWords, key string, room source.ChatRoomNow, f roomDeskFacts, w, pad float32, closed bool) {
	d := &s.rdesk
	rec := d.record
	busy := rec != nil && rec.busy
	ui.Column(c).Key("room-composer").Width(w).Padding(10, pad, 12, pad).Gap(6).Background(p.Bg).BorderWidth(1, 0, 0, 0).BorderColor(p.Divider).Children(func() {
		if parent, ok := f.ByID[d.replyTo]; ok && d.replyTo > 0 {
			ui.Row(c).Width(w - 2*pad).Gap(8).AlignItems(ui.Center).Children(func() {
				deskText(c, "↩ "+fmt.Sprintf(words.Replying, parent.Author.Username)+": "+shownWords(parent.Text), 12, p.Soft).SingleLine().Grow(1).MinWidth(0)
				deskButton(c, p, "room-reply-cancel", "×", btnQuiet, false, func() { d.replyTo = 0 }).Label(words.CancelReply).Padding(0, 0)
			})
		} else {
			steadyGap(c)
		}
		ui.Row(c).Width(w - 2*pad).Gap(8).AlignItems(ui.Center).Children(func() {
			hint := words.Placeholder
			if closed {
				hint = roomDeskSentence(shownOr(roomDeskClosedWord(room), "room_ended"), room.Owner, words)
			}
			deskField(c, p, "room-draft", words.Placeholder, hint, &d.draft, false).Grow(1).MinWidth(0).Disabled(closed).
				OnSubmit(func() { s.roomDeskRecord(key) })
			label := words.Send
			if busy {
				label = words.Sending
			} else if rec != nil && rec.err != "" {
				label = words.Retry
			}
			deskButton(c, p, "room-post", label, btnPrimary, closed || busy || strings.TrimSpace(d.draft) == "", func() { s.roomDeskRecord(key) })
		})
		if rec != nil && rec.err != "" && !busy {
			deskText(c, roomDeskSentence(rec.err, room.Owner, words), 12, p.Danger).Width(w - 2*pad).Role(ui.RoleStatus)
		} else {
			deskText(c, fmt.Sprintf(words.Visible, room.Workspace)+" · "+words.DraftLocal, 11.5, p.Soft).Width(w - 2*pad)
		}
	})
}

// roomDeskHost is the window's store and the room's device when this desk is a
// member's app on the desktop: its room sheet (members, leave) is the window's.
func (s *Store) roomDeskHost() (*Store, string) {
	host := s.dockHost
	if host == nil || s.member == nil {
		return nil, ""
	}
	if _, chat := host.src.(source.RoomChat); !chat {
		return nil, ""
	}
	if a := host.p6.roomApp; a != nil && a.st == s {
		return host, a.deviceID
	}
	return nil, ""
}

func roomDeskClosedWord(room source.ChatRoomNow) string {
	if room.State == "ended" {
		return "room_ended"
	}
	return ""
}

// roomDeskHanded is the hand-off's flight: the chosen lines as dots, 250 ms into the
// capsule's Agents end, then a line naming who took it. Less motion: the line only.
func (s *Store) roomDeskHanded(c *ui.Context, p deskInk, words *roomDeskWords, w, h float32) {
	d := &s.rdesk
	if d.handed == "" || time.Since(d.handedAt) > roomHandSay {
		steadyGap(c)
		return
	}
	since := time.Since(d.handedAt)
	line := fmt.Sprintf(words.Handed, d.handed)
	if !d.handedSaid {
		d.handedSaid = true
		c.Announce(line)
	}
	if t := float32(since.Milliseconds()) / roomHandMS; t < 1 && !c.Preferences().ReduceMotion {
		ease := 1 - (1-t)*(1-t)*(1-t)
		fromX, fromY := w/2, h-90
		toX, toY := min(w-60, float32(190)), float32(78)
		ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).HitTest(p6NoHit).Children(func() {
			for i := range min(d.handedN, 5) {
				off := float32(i*10) - float32(min(d.handedN, 5)-1)*5
				x := fromX + off + (toX-fromX-off)*ease
				y := fromY + (toY-fromY)*ease
				size := 10 - 4*ease
				ui.Box(c).Absolute().Left(x-size/2).Top(y-size/2).Size(size, size).Radius(p.R(size / 2)).Background(p.Coral)
			}
		})
		c.After(16 * time.Millisecond)
	} else {
		steadyGap(c)
	}
	ui.Row(c).Key("room-handed").Absolute().Top(104).Left(0).Width(w).Justify(ui.Center).HitTest(p6NoHit).Children(func() {
		ui.Box(c).Padding(8, 14).Radius(p.R(999)).Background(p.Ink).Role(ui.RoleStatus).Label(line).Children(func() {
			ui.Text(c, "✦ "+line).Font(Sans).FontSize(13).FontWeight(600).TextColor(p.Bg).NoWrap()
		})
	})
	c.After(roomHandSay - since + 16*time.Millisecond)
}
