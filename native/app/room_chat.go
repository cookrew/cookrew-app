package app

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"slices"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE ROOM'S CHAT ON THE CHAT PAGE (owner 2026-12-16: 「users可直接在群聊中聊天，@agent
// 自动把未读当作上下文输入」). The box is a chat box here: words with no one named are
// said to the room, everyone sees them, and no agent starts; "@Name …" (or the box's
// own agent) reaches that one agent, given — below its words — what it has not seen
// in the room since it was last @'d (main/room-log.ts). Older messages are the
// agent's to look up itself with `cookrew room search`, which every agent of the room
// is told about the way it is told about the TODO board (main/room-prompt.ts).

// roomChat is the room's chat as this window last read it.
type roomChat struct {
	ws      string
	entries []source.RoomLogEntry
	at      time.Time
	busy    bool
}

const (
	// roomChatEvery is how often the chat page reads the room again while it is in front.
	roomChatEvery = 2 * time.Second
	// roomChatShown is how many of the room's own messages the timeline keeps in sight.
	roomChatShown = 30
	// roomChatPlaceholder says where Enter goes when no agent is in the box.
	roomChatPlaceholder = "Say something to the room · @ an agent to give it work"
)

// roomChatOn: the chat page is in front and its machine keeps a room's chat.
func (s *Store) roomChatOn() bool {
	_, ok := s.src.(source.RoomLogBook)
	return ok && s.agentsChatOn()
}

// roomRefresh reads the room's chat, at most every roomChatEvery (force: now).
func (s *Store) roomRefresh(wsID string, force bool) {
	book, ok := s.src.(source.RoomLogBook)
	if !ok || wsID == "" {
		return
	}
	if s.room.ws != wsID {
		s.room = roomChat{ws: wsID}
	}
	if s.room.busy || (!force && time.Since(s.room.at) < roomChatEvery) {
		return
	}
	s.room.busy = true
	cardCall(s, func(ctx context.Context) ([]source.RoomLogEntry, error) {
		return book.RoomLogList(ctx, wsID, 200)
	}, func(list []source.RoomLogEntry, err error) {
		if s.room.ws != wsID {
			return
		}
		s.room.busy, s.room.at = false, time.Now()
		if err == nil {
			s.room.entries = list
		}
	})
}

// roomSays is the room's own messages the timeline shows: what was said to the room, the newest.
func (s *Store) roomSays(wsID string) []source.RoomLogEntry {
	if s.room.ws != wsID {
		return nil
	}
	var says []source.RoomLogEntry
	for _, e := range s.room.entries {
		if e.Kind == "say" {
			says = append(says, e)
		}
	}
	if len(says) > roomChatShown {
		says = says[len(says)-roomChatShown:]
	}
	return says
}

// roomTakes sends the box's words through the room on the chat page: no one named, they are said
// to the room; an @ or the box's own agent, they go to that agent with what it has not read. A
// menu's answer and a bare Enter keep their own ways (false: promptSubmit goes on as before).
func (s *Store) roomTakes(to string, plan sendPlan, text string, item *promptArtifact, arts []promptArtifact, rows []whoRow) bool {
	if !s.roomChatOn() {
		return false
	}
	ws := s.openWorkspace()
	d := s.promptDraft(to)
	back := func() {
		if *s.promptDraft(to) == "" {
			*s.promptDraft(to) = text
		}
	}
	switch plan.Kind {
	case "new":
		*d = ""
		s.roomSay(ws.ID, plan.Words, back)
		return true
	case "mention", "agent":
		if plan.Kind == "agent" && s.liveMenu(to) != nil {
			return false
		}
		out, _ := saidAs(withItemRef(plan.Words, item, arts), plan.ID, arts, rows)
		if jsTrim(out) == "" {
			return false
		}
		*d = ""
		s.roomMention(plan.ID, jsTrim(out), back)
		s.leaveToast(s.agentName(plan.ID, rows), shownWords(plan.Words))
		return true
	}
	return false
}

// roomSay says words to the room; back puts them in the box again when they did not go.
func (s *Store) roomSay(wsID, text string, back func()) {
	book, ok := s.src.(source.RoomLogBook)
	if !ok {
		back()
		return
	}
	cardCall(s, func(ctx context.Context) (source.RoomLogEntry, error) {
		return book.RoomLogSay(ctx, wsID, text)
	}, func(e source.RoomLogEntry, err error) {
		if err != nil {
			back()
			s.promptError("Not said: " + err.Error())
			return
		}
		if s.room.ws == wsID && !slices.ContainsFunc(s.room.entries, func(x source.RoomLogEntry) bool { return x.ID == e.ID }) {
			s.room.entries = append(s.room.entries, e)
		}
		s.chatScroll.Y = math.MaxFloat32
	})
}

// roomMention gives one agent the words (and, from main, what it has not read in the room). The
// box's draft for that agent was being typed into its own line as it was written (live_line.go):
// that line is emptied first, so the words do not reach it twice.
func (s *Store) roomMention(id, words string, back func()) {
	book, ok := s.src.(source.RoomLogBook)
	if !ok {
		back()
		return
	}
	s.noteInput(id)
	s.markSent(id, words)
	keys := ""
	if typed := s.lineOf(id).typed; typed != "" {
		if s.lineRebuilt(id) {
			keys = codexClear
		} else {
			keys = lineKeys(typed, "")
		}
	}
	s.endLine(id)
	send := func() {
		cardCall(s, func(ctx context.Context) (source.RoomMentionSent, error) {
			return book.RoomLogMention(ctx, id, words)
		}, func(_ source.RoomMentionSent, err error) {
			if err != nil {
				delete(s.sent, id)
				back()
				s.promptError("Not sent: " + err.Error())
				return
			}
			s.room.at = time.Time{} // the @ is in the room now: read it again
		})
	}
	if keys == "" {
		send()
		return
	}
	s.typeKeysThen(id, keys, func(error) { s.update(send) })
}

// chatItem is one row of the timeline: an agent's round, or a message said to the room.
type chatItem struct {
	agent *FleetAgent
	say   *source.RoomLogEntry
	at    float64
	key   string
}

// chatItems is the feed's agents and the room's messages in one time order.
func (s *Store) chatItems(ws *FleetWorkspace, feed []FleetAgent) []chatItem {
	items := make([]chatItem, 0, len(feed))
	for i := range feed {
		items = append(items, chatItem{agent: &feed[i], at: s.chatAt(feed[i]), key: feed[i].ID})
	}
	says := s.roomSays(ws.ID)
	for i := range says {
		items = append(items, chatItem{say: &says[i], at: says[i].At, key: fmt.Sprintf("say-%d", says[i].ID)})
	}
	slices.SortStableFunc(items, func(a, b chatItem) int { return compareChatTime(a.at, b.at) })
	return items
}

// chatRoomSay is a message said to the room: a person's on the right, as a prompt sits, an
// agent's on the left by its face.
func (s *Store) chatRoomSay(c *ui.Context, k Ink, ws *FleetWorkspace, e source.RoomLogEntry, width float32) ui.Element {
	var who *FleetAgent
	if e.From.TerminalID != "" {
		for i := range ws.Agents {
			if ws.Agents[i].ID == e.From.TerminalID {
				who = &ws.Agents[i]
			}
		}
	}
	person := e.From.TerminalID == ""
	row := ui.Row(c.Key(fmt.Sprintf("room-say-%d", e.ID))).Width(width).Gap(7).AlignItems(ui.End).Transition(slipIn)
	if person {
		row = row.Justify(ui.End)
	}
	row.Children(func() {
		if !person {
			s.slipFace(c, k, who, 24)
		}
		align := ui.Start
		if person {
			align = ui.End
		}
		ui.Column(c).Shrink(1).MinWidth(0).Gap(2).AlignItems(align).Children(func() {
			when := time.UnixMilli(int64(e.At)).Format("15:04")
			ui.Text(c, e.From.Name+" · "+when).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
			ui.Row(c).MaxWidth(max(1, width*0.78)).Padding(6, 11).Radius(k.R(14)).Background(k.Paper2).Children(func() {
				ui.Text(c, e.Text).FontSize(chatBubbleFontSize).TextColor(k.Ink).Wrap().MaxLines(12).Shrink(1)
			})
		})
		if person {
			s.slipFace(c, k, nil, 24)
		}
	})
	return row
}

// roomBlockTail is the unread block an @ carries below its words (shared/room-log.ts · roomBlock).
var roomBlockTail = regexp.MustCompile(`(?s)\n*\[room · [^\n]*\].*?\n\[/room\]\s*$`)

// withoutRoomBlock is a prompt as its bubble shows it: the words alone.
func withoutRoomBlock(text string) string { return roomBlockTail.ReplaceAllString(text, "") }
