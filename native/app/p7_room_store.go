package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// ONE ROOM, HELD FOR EVERY PART OF A SHARED CARD THAT DRAWS IT
// (room-chat/room-chat-store.ts, card-room.ts): read once, kept fresh while
// anything looks, dropped when nothing does.
//
//   on the machine's own page (deviceID "")   its api/room (source.RoomPage),
//                                             asked every 3 s
//   in the desktop's window (a member's view) main's room/room-chat.ts
//                                             (source.RoomChat), which pushes
//                                             new messages (chat:event), read
//                                             whole every 20 s
//
// A machine with no room answers so once and is not asked again for that page.
//
// Immediate mode stands in for subscribe: a part that draws a room calls
// roomLook every frame it shows it; a room no frame looked at in the last
// pass is let go (p7RoomPass). Shared by the owner's side (P7) and a member's
// (P6): call p7CardRoom / p7MemberRoom / roomLook, roomHeard.

const (
	p7RoomHereEvery   = 3 * time.Second
	p7RoomPushedEvery = 20 * time.Second
	// p7RoomPageMax is the most messages one read asks for, in pages of 200 (remote-api.ts · roomRead).
	p7RoomPages, p7RoomPageSize = 5, 200
)

// p7RoomState is RoomChatState: loading | none | ready | failed.
type p7RoomState struct {
	Kind     string
	Room     source.ChatRoomNow
	Messages []source.RoomMessage
	// Error is why words cannot be said just now (ready), or why it could not be read (failed); "" when they can.
	Error string
}

type p7RoomEntry struct {
	state    p7RoomState
	deviceID string
	looked   uint64
	stop     context.CancelFunc
}

// p7Rooms is the store (a Store's field: each window, and each guest, its own).
type p7Rooms struct {
	entries map[string]*p7RoomEntry
	// none is pages with no room, for the life of this page.
	none map[string]bool
	pass uint64
}

// roomKeyOf is roomKeyOf: the sandbox's id, or this page's own machine.
func roomKeyOf(deviceID string) string {
	if deviceID != "" {
		return "device:" + deviceID
	}
	return "here:0"
}

// p7RoomPass starts a frame: a room no part looked at last frame is let go.
func (s *Store) p7RoomPass() {
	r := &s.p7Room
	r.pass++
	for key, e := range r.entries {
		if e.looked+1 < r.pass {
			if e.stop != nil {
				e.stop()
			}
			delete(r.entries, key)
		}
	}
}

// roomLook is useRoomChatState: the room under key, held while a frame asks for it.
func (s *Store) roomLook(key, deviceID string) p7RoomState {
	r := &s.p7Room
	if r.entries == nil {
		r.entries, r.none = map[string]*p7RoomEntry{}, map[string]bool{}
	}
	e := r.entries[key]
	if e == nil {
		e = &p7RoomEntry{state: p7RoomState{Kind: "loading"}, deviceID: deviceID}
		if r.none[key] {
			e.state = p7RoomState{Kind: "none"}
		}
		r.entries[key] = e
		if !r.none[key] {
			s.p7RoomStart(key, e)
		}
	}
	e.looked = r.pass
	return e.state
}

// roomHeard is heard: a message this window just said, shown before the next read brings it.
func (s *Store) roomHeard(key string, m source.RoomMessage) {
	if e := s.p7Room.entries[key]; e != nil && e.state.Kind == "ready" {
		e.state.Messages = p7MergeMessages(e.state.Messages, []source.RoomMessage{m})
	}
}

func (s *Store) p7RoomSet(key string, st p7RoomState) {
	if e := s.p7Room.entries[key]; e != nil {
		e.state = st
	}
}

// p7RoomApply is the store's apply: an answer (nil: this page has no way to ask) into the state.
func (s *Store) p7RoomApply(key string, a *source.ChatAnswer[source.ChatRoomRead]) {
	e := s.p7Room.entries[key]
	if e == nil {
		return
	}
	now := e.state
	if a == nil {
		s.p7RoomSet(key, p7RoomState{Kind: "none"})
		return
	}
	if !a.OK {
		if a.Error == "no_room" && now.Kind != "ready" {
			s.p7Room.none[key] = true
			s.p7RoomSet(key, p7RoomState{Kind: "none"})
			return
		}
		if now.Kind == "ready" {
			now.Error = a.Error
			s.p7RoomSet(key, now)
			return
		}
		s.p7RoomSet(key, p7RoomState{Kind: "failed", Error: a.Error})
		return
	}
	var held []source.RoomMessage
	if now.Kind == "ready" {
		held = now.Messages
	}
	errWord := ""
	if a.Value.Room.State == "ended" {
		errWord = "room_ended"
	}
	msgs := p7MergeMessages(held, a.Value.Messages)
	if msgs == nil {
		msgs = []source.RoomMessage{}
	}
	s.p7RoomSet(key, p7RoomState{Kind: "ready", Room: a.Value.Room, Messages: msgs, Error: errWord})
}

// p7RoomRead is one read of a room: this page's own, or a device's through main.
func (s *Store) p7RoomRead(ctx context.Context, deviceID string, after int64) *source.ChatAnswer[source.ChatRoomRead] {
	if deviceID == "" {
		page, ok := s.src.(source.RoomPage)
		if !ok {
			return nil
		}
		a := p7RoomPageRead(ctx, page, after)
		return &a
	}
	chat, ok := s.roomChat()
	if !ok {
		return nil
	}
	a, err := chat.ChatRoom(ctx, deviceID, after)
	if err != nil {
		return &source.ChatAnswer[source.ChatRoomRead]{Error: "offline"}
	}
	return &a
}

// p7RoomPageRead is remote-api.ts · roomRead: GET api/room (as its owner), then
// its messages after `after`, page by page.
func p7RoomPageRead(ctx context.Context, page source.RoomPage, from int64) source.ChatAnswer[source.ChatRoomRead] {
	fail := func(status int, body json.RawMessage) source.ChatAnswer[source.ChatRoomRead] {
		var b any
		json.Unmarshal(body, &b)
		return source.ChatAnswer[source.ChatRoomRead]{Error: p7ChatErrorOf(status, b)}
	}
	// The first page of messages does not depend on the room's info: both go at once,
	// one sandbox round trip instead of two (the page's own room, through the relay).
	after := max(from, 0)
	type answer struct {
		status int
		body   json.RawMessage
	}
	first := make(chan answer, 1)
	go func() {
		status, body := page.RoomCall(ctx, "GET", source.RoomMessagesPath(after), nil)
		first <- answer{status, body}
	}()
	status, body := page.RoomCall(ctx, "GET", "/api/room", nil)
	if status != 200 {
		return fail(status, body)
	}
	var info any
	json.Unmarshal(body, &info)
	room, ok := p7ChatRoomOf(info, "owner", nil, nil)
	if !ok {
		return source.ChatAnswer[source.ChatRoomRead]{Error: "no_room"}
	}
	messages := []source.RoomMessage{}
	for i := range p7RoomPages {
		var status int
		var body json.RawMessage
		if i == 0 {
			got := <-first
			status, body = got.status, got.body
		} else {
			status, body = page.RoomCall(ctx, "GET", source.RoomMessagesPath(after), nil)
		}
		if status != 200 {
			return fail(status, body)
		}
		var b any
		json.Unmarshal(body, &b)
		var got []source.RoomMessage
		for _, m := range p7ChatMessagesOf(b) {
			if m.ID > after {
				got = append(got, m)
			}
		}
		messages = append(messages, got...)
		if len(got) < p7RoomPageSize {
			break
		}
		after = got[len(got)-1].ID
	}
	return source.ChatAnswer[source.ChatRoomRead]{OK: true, Value: source.ChatRoomRead{Room: room, Messages: messages}}
}

// p7RoomStart is the store's start: read now and on the clock; a device's room
// is watched (chat:watch) while it is held, and let go with it.
func (s *Store) p7RoomStart(key string, e *p7RoomEntry) {
	if s.ctx == nil || s.update == nil {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	e.stop = cancel
	deviceID := e.deviceID
	chat, pushed := s.src.(source.RoomChat)
	pushed = pushed && deviceID != ""
	every := p7RoomHereEvery
	if pushed {
		every = p7RoomPushedEvery
		go func() {
			zero := int64(0)
			chat.ChatWatch(ctx, deviceID, &zero)
			<-ctx.Done()
			// Let go: its own short call, past the held room's end.
			stopCtx, done := context.WithTimeout(context.Background(), 5*time.Second)
			defer done()
			chat.ChatWatch(stopCtx, deviceID, nil)
		}()
	}
	read := func() {
		after := make(chan int64, 1)
		s.update(func() {
			n := int64(0)
			if cur := s.p7Room.entries[key]; cur != nil && cur.state.Kind == "ready" && len(cur.state.Messages) > 0 {
				n = cur.state.Messages[len(cur.state.Messages)-1].ID
			}
			after <- n
		})
		var from int64
		select {
		case from = <-after:
		case <-ctx.Done():
			return
		}
		a := s.p7RoomRead(ctx, deviceID, from)
		if ctx.Err() != nil {
			return
		}
		s.update(func() {
			if cur := s.p7Room.entries[key]; cur == e {
				s.p7RoomApply(key, a)
			}
		})
	}
	go func() {
		read()
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				read()
			}
		}
	}()
}

// p7RoomPushed is the store's onChatEvent: new messages (or why not) for a watched device.
func (s *Store) p7RoomPushed(payload json.RawMessage) {
	var ev struct {
		DeviceID string          `json:"deviceId"`
		Messages json.RawMessage `json:"messages"`
		Error    *string         `json:"error"`
	}
	if json.Unmarshal(payload, &ev) != nil || ev.DeviceID == "" {
		return
	}
	key := roomKeyOf(ev.DeviceID)
	e := s.p7Room.entries[key]
	if e == nil || e.deviceID != ev.DeviceID || e.state.Kind != "ready" {
		return
	}
	var list any
	json.Unmarshal(ev.Messages, &list)
	more := p7ChatMessagesOf(map[string]any{"messages": list})
	e.state.Messages = p7MergeMessages(e.state.Messages, more)
	if ev.Error != nil {
		e.state.Error = *ev.Error
	}
}

// p7CardRoom is card-room.ts · CardRoom: the room whose CHAT a card is.
type p7CardRoom struct {
	Key      string
	DeviceID string // "" on the machine's own page
	Room     source.ChatRoomNow
	Messages []source.RoomMessage
	Error    string
}

// p7CardRoom is useCardRoom: this page's own room, when card is its card. Only a
// machine's own page may hold one (a page served by a machine, the console's
// machine, a desktop's guest view); a desktop's own cards are never a room's.
func (s *Store) p7CardRoom(id, name string) *p7CardRoom {
	if _, page := s.src.(source.RoomPage); !page || s.shell.demo || id == "" {
		return nil
	}
	key := roomKeyOf("")
	st := s.roomLook(key, "")
	if st.Kind != "ready" || !p7IsRoomCard(st.Room, id, name) {
		return nil
	}
	return &p7CardRoom{Key: key, Room: st.Room, Messages: st.Messages, Error: st.Error}
}

// p7MemberRoom is useMemberRoom: a member's room on another account's sandbox.
func (s *Store) p7MemberRoom(deviceID string) (string, p7RoomState) {
	key := roomKeyOf(deviceID)
	if deviceID == "" {
		return roomKeyOf("-"), p7RoomState{Kind: "none"}
	}
	return key, s.roomLook(key, deviceID)
}
