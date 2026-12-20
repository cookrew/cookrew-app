package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// THE OWNER'S ROOM ON THE PHONE (console-owner-room.ts, owner 2026-12-19: Share on the
// phone's own sandbox said "In this room · That did not work"). The desktop's window asks
// main for its rooms (source.Owner · chat:*); the phone app's machine store is a Remote,
// which has no main to ask, so this is the owner's half of the room on the phone:
//
//	the registry  GET /v2/me/rooms, PUT /v2/rooms/:id/members, the invite links,
//	              with the phone's own session
//	the sandbox   its api/room… over the phone's own line to it (sealed, console relay.go)
//
// Only the owner's: no Leave (an owner never leaves its own room), no member's room,
// no pushes (the store asks again every few seconds, p7RoomHereEvery).

// phoneRoomsDeps is what the phone's console lends it.
type phoneRoomsDeps struct {
	// Registry is one call at the registry with the session (status 0: nothing arrived).
	Registry func(ctx context.Context, method, path string, body any) (int, json.RawMessage)
	// Machine is one call on one of the account's machines (status 0: nothing arrived).
	Machine func(ctx context.Context, deviceID, method, route string, body []byte) (int, json.RawMessage)
	// Username is who is signed in; "" when nobody.
	Username func() string
	Now      func() time.Time
}

// phoneRooms is source.RoomChat and source.RoomInvites for the owner's own sandboxes.
type phoneRooms struct {
	d phoneRoomsDeps

	mu   sync.Mutex
	held *struct {
		at    time.Time
		rooms []phoneRoomView
	}
}

// phoneRoomView is shared/rooms.ts · RoomView, as the phone needs it.
type phoneRoomView struct {
	ID        string              `json:"id"`
	DeviceID  string              `json:"deviceId"`
	Account   string              `json:"account"`
	Workspace string              `json:"workspace"`
	State     string              `json:"state"`
	Members   []source.ChatMember `json:"members"`
}

const phoneRoomsFresh = 30 * time.Second

var (
	phoneRoomDevice = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	errNotARoomCall = errors.New("rooms: not a call the phone makes")
)

func newPhoneRooms(d phoneRoomsDeps) *phoneRooms {
	if d.Now == nil {
		d.Now = time.Now
	}
	return &phoneRooms{d: d}
}

func (p *phoneRooms) roomsNow(ctx context.Context, fresh bool) []phoneRoomView {
	p.mu.Lock()
	held := p.held
	p.mu.Unlock()
	if !fresh && held != nil && p.d.Now().Sub(held.at) < phoneRoomsFresh {
		return held.rooms
	}
	status, body := p.d.Registry(ctx, "GET", "/v2/me/rooms", nil)
	var read struct {
		Rooms []phoneRoomView `json:"rooms"`
	}
	if status != 200 || json.Unmarshal(body, &read) != nil || read.Rooms == nil {
		if held != nil {
			return held.rooms
		}
		return nil
	}
	p.mu.Lock()
	p.held = &struct {
		at    time.Time
		rooms []phoneRoomView
	}{p.d.Now(), read.Rooms}
	p.mu.Unlock()
	return read.Rooms
}

// ownRoom is this account's own room on the sandbox: from the held list, else read again once.
func (p *phoneRooms) ownRoom(ctx context.Context, deviceID string) *phoneRoomView {
	self := p.d.Username()
	if self == "" || !phoneRoomDevice.MatchString(deviceID) {
		return nil
	}
	find := func(rooms []phoneRoomView) *phoneRoomView {
		for i := range rooms {
			if strings.EqualFold(rooms[i].DeviceID, deviceID) && strings.EqualFold(rooms[i].Account, self) {
				return &rooms[i]
			}
		}
		return nil
	}
	if r := find(p.roomsNow(ctx, false)); r != nil {
		return r
	}
	return find(p.roomsNow(ctx, true))
}

// rowOf is the room as the owner's row: the owner first, then the members.
func phoneRowOf(room phoneRoomView) source.RoomRow {
	members := []source.ChatMember{{Username: room.Account, Role: "owner"}}
	for _, m := range room.Members {
		if !strings.EqualFold(m.Username, room.Account) {
			members = append(members, source.ChatMember{Username: m.Username, Role: "member"})
		}
	}
	return source.RoomRow{DeviceID: room.DeviceID, RoomID: room.ID, Owner: room.Account, Workspace: room.Workspace, State: room.State, Role: "owner", Members: members}
}

func (p *phoneRooms) machine(ctx context.Context, deviceID, method, route string, in any) (int, any) {
	var raw []byte
	if in != nil {
		raw, _ = json.Marshal(in)
	}
	status, body := p.d.Machine(ctx, deviceID, method, route, raw)
	var out any
	json.Unmarshal(body, &out)
	return status, out
}

func failed[T any](status int, body any) source.ChatAnswer[T] {
	return source.ChatAnswer[T]{Error: p7ChatErrorOf(status, body)}
}

func (p *phoneRooms) ChatRooms(ctx context.Context) (source.ChatAnswer[[]source.RoomRow], error) {
	self := p.d.Username()
	if self == "" {
		return source.ChatAnswer[[]source.RoomRow]{Error: "removed"}, nil
	}
	rooms := p.roomsNow(ctx, false)
	if rooms == nil {
		return source.ChatAnswer[[]source.RoomRow]{Error: "offline"}, nil
	}
	// Its own rooms, and those others shared with it (the registry lists only rooms it is in):
	// a member's row is the Room panel's Shared with you (dock_shared.go).
	rows := []source.RoomRow{}
	for _, r := range rooms {
		row := phoneRowOf(r)
		if !strings.EqualFold(r.Account, self) {
			row.Role = "member"
		}
		rows = append(rows, row)
	}
	return source.ChatAnswer[[]source.RoomRow]{OK: true, Value: rows}, nil
}

func (p *phoneRooms) messagesAfter(ctx context.Context, deviceID string, after int64) []source.RoomMessage {
	all := []source.RoomMessage{}
	for range p7RoomPages {
		status, body := p.machine(ctx, deviceID, "GET", strings.TrimPrefix(source.RoomMessagesPath(after), "/"), nil)
		if status != 200 {
			break
		}
		var got []source.RoomMessage
		for _, m := range p7ChatMessagesOf(body) {
			if m.ID > after {
				got = append(got, m)
			}
		}
		all = append(all, got...)
		if len(got) < p7RoomPageSize {
			break
		}
		after = got[len(got)-1].ID
	}
	return all
}

func (p *phoneRooms) ChatRoom(ctx context.Context, deviceID string, after int64) (source.ChatAnswer[source.ChatRoomRead], error) {
	room := p.ownRoom(ctx, deviceID)
	if room == nil {
		return source.ChatAnswer[source.ChatRoomRead]{Error: "no_room"}, nil
	}
	status, info := p.machine(ctx, room.DeviceID, "GET", "api/room", nil)
	if status != 200 {
		return failed[source.ChatRoomRead](status, info), nil
	}
	roomID, device := room.ID, room.DeviceID
	now, ok := p7ChatRoomOf(info, "owner", &roomID, &device)
	if !ok {
		return source.ChatAnswer[source.ChatRoomRead]{Error: "failed"}, nil
	}
	// Who is in it is the registry's word: the sandbox shows a list up to a minute old
	// (room-chat-client.ts · room), so right after an INVITE it did not name the new member.
	now.Members = phoneRoomMembers(room)
	// The registry ends a room with its sandbox; the sandbox may not have heard yet.
	if room.State == "ended" {
		now.State = "ended"
	}
	return source.ChatAnswer[source.ChatRoomRead]{OK: true, Value: source.ChatRoomRead{Room: now, Messages: p.messagesAfter(ctx, room.DeviceID, max(after, 0))}}, nil
}

func (p *phoneRooms) say(ctx context.Context, deviceID, text string, in map[string]any) (source.ChatAnswer[source.RoomMessage], error) {
	room := p.ownRoom(ctx, deviceID)
	if room == nil {
		return source.ChatAnswer[source.RoomMessage]{Error: "removed"}, nil
	}
	if room.State == "ended" {
		return source.ChatAnswer[source.RoomMessage]{Error: "room_ended"}, nil
	}
	status, body := p.machine(ctx, room.DeviceID, "POST", "api/room/messages", in)
	if status != 200 && status != 201 {
		return failed[source.RoomMessage](status, body), nil
	}
	m, ok := p7SentMessageOf(body)
	if !ok {
		return source.ChatAnswer[source.RoomMessage]{Error: "failed"}, nil
	}
	return source.ChatAnswer[source.RoomMessage]{OK: true, Value: m}, nil
}

func (p *phoneRooms) ChatPost(ctx context.Context, deviceID, text string) (source.ChatAnswer[source.RoomMessage], error) {
	if strings.TrimSpace(text) == "" {
		return source.ChatAnswer[source.RoomMessage]{Error: "bad_text"}, nil
	}
	return p.say(ctx, deviceID, text, map[string]any{"text": text})
}

func (p *phoneRooms) ChatSend(ctx context.Context, deviceID, text string) (source.ChatAnswer[source.RoomMessage], error) {
	return p.ChatPost(ctx, deviceID, text)
}

// ChatWatch: nothing is pushed on the phone; the store asks again on its clock.
func (p *phoneRooms) ChatWatch(context.Context, string, *int64) (bool, error) { return false, nil }

func (p *phoneRooms) ChatShare(ctx context.Context, deviceID string, usernames []string) (source.ChatAnswer[[]string], error) {
	if len(usernames) > 20 {
		return source.ChatAnswer[[]string]{Error: "bad_text"}, nil
	}
	room := p.ownRoom(ctx, deviceID)
	if room == nil {
		return source.ChatAnswer[[]string]{Error: "removed"}, nil
	}
	if usernames == nil {
		usernames = []string{}
	}
	status, body := p.d.Registry(ctx, "PUT", "/v2/rooms/"+url.PathEscape(room.ID)+"/members", map[string]any{"usernames": usernames})
	var view phoneRoomView
	if status/100 != 2 || json.Unmarshal(body, &view) != nil || view.ID == "" {
		var said struct {
			Error string `json:"error"`
		}
		json.Unmarshal(body, &said)
		if status == 0 {
			return source.ChatAnswer[[]string]{Error: "offline"}, nil
		}
		return source.ChatAnswer[[]string]{Error: p7ChatErrorOf(400, map[string]any{"error": said.Error})}, nil
	}
	p.mu.Lock()
	p.held = nil
	p.mu.Unlock()
	members := []string{}
	for _, m := range view.Members {
		if m.Role == "member" {
			members = append(members, m.Username)
		}
	}
	return source.ChatAnswer[[]string]{OK: true, Value: members}, nil
}

// ChatLeave: an owner never leaves its own room.
func (p *phoneRooms) ChatLeave(context.Context, string) (source.ChatAnswer[bool], error) {
	return source.ChatAnswer[bool]{Error: "failed"}, nil
}

func (p *phoneRooms) ChatCollab(ctx context.Context, deviceID string, on *bool, ack string) (source.ChatAnswer[source.CollabNow], error) {
	room := p.ownRoom(ctx, deviceID)
	if room == nil {
		return source.ChatAnswer[source.CollabNow]{Error: "removed"}, nil
	}
	var status int
	var body any
	if on == nil {
		status, body = p.machine(ctx, room.DeviceID, "GET", "api/room/collab", nil)
	} else {
		in := map[string]any{"on": *on}
		if ack != "" {
			in["ack"] = ack
		}
		status, body = p.machine(ctx, room.DeviceID, "POST", "api/room/collab", in)
	}
	if status != 200 {
		return failed[source.CollabNow](status, body), nil
	}
	now, ok := p7CollabNowOf(body)
	if !ok {
		return source.ChatAnswer[source.CollabNow]{Error: "failed"}, nil
	}
	return source.ChatAnswer[source.CollabNow]{OK: true, Value: now}, nil
}

// answered decodes a 200 into T, or says why not.
func answered[T any](status int, body any) source.ChatAnswer[T] {
	if status != 200 {
		return failed[T](status, body)
	}
	raw, _ := json.Marshal(body)
	var v T
	if json.Unmarshal(raw, &v) != nil {
		return source.ChatAnswer[T]{Error: "failed"}
	}
	return source.ChatAnswer[T]{OK: true, Value: v}
}

func (p *phoneRooms) ChatCards(ctx context.Context, deviceID string) (source.ChatAnswer[source.MemberCards], error) {
	room := p.ownRoom(ctx, deviceID)
	if room == nil {
		return source.ChatAnswer[source.MemberCards]{Error: "removed"}, nil
	}
	status, body := p.machine(ctx, room.DeviceID, "GET", "api/room/cards", nil)
	return answered[source.MemberCards](status, body), nil
}

func (p *phoneRooms) ChatCardGrant(ctx context.Context, deviceID, cardID, username string, on bool) (source.ChatAnswer[source.MemberGrants], error) {
	if !p7CardIDRe.MatchString(cardID) {
		return source.ChatAnswer[source.MemberGrants]{Error: "no_room"}, nil
	}
	room := p.ownRoom(ctx, deviceID)
	if room == nil {
		return source.ChatAnswer[source.MemberGrants]{Error: "removed"}, nil
	}
	status, body := p.machine(ctx, room.DeviceID, "POST", "api/room/cards/"+cardID+"/grants", map[string]any{"username": username, "on": on})
	return answered[source.MemberGrants](status, body), nil
}

// ChatCardCall is a member's card calls: none on the owner's phone.
func (p *phoneRooms) ChatCardCall(context.Context, string, ...any) (json.RawMessage, error) {
	return nil, errNotARoomCall
}

func roomsWire[T any](status int, body json.RawMessage) source.RoomsWire[T] {
	if status == 0 {
		return source.RoomsWire[T]{Error: "offline"}
	}
	if status/100 == 2 {
		var v T
		if status != 204 && json.Unmarshal(body, &v) != nil {
			return source.RoomsWire[T]{Error: "bad_answer"}
		}
		return source.RoomsWire[T]{OK: true, Value: v}
	}
	var said struct {
		Error string `json:"error"`
	}
	json.Unmarshal(body, &said)
	switch {
	case status == 401:
		return source.RoomsWire[T]{Error: "session-expired"}
	case status == 429:
		return source.RoomsWire[T]{Error: "rate_limited"}
	case said.Error != "":
		return source.RoomsWire[T]{Error: said.Error}
	}
	return source.RoomsWire[T]{Error: "http_" + strconv.Itoa(status)}
}

func (p *phoneRooms) RoomInvitesNew(ctx context.Context, roomID string) (source.RoomsWire[source.RoomInvite], error) {
	status, body := p.d.Registry(ctx, "POST", "/v2/rooms/"+url.PathEscape(roomID)+"/invites", map[string]any{})
	return roomsWire[source.RoomInvite](status, body), nil
}

func (p *phoneRooms) RoomInvitesRevoke(ctx context.Context, roomID, token string) (source.RoomsWire[bool], error) {
	status, body := p.d.Registry(ctx, "DELETE", "/v2/rooms/"+url.PathEscape(roomID)+"/invites/"+url.PathEscape(token), nil)
	if status/100 == 2 {
		// Any 2xx is the link gone (rooms-answer.ts · leftOf), with or without a body.
		return source.RoomsWire[bool]{OK: true, Value: true}, nil
	}
	return roomsWire[bool](status, body), nil
}

var (
	_ source.RoomChat    = (*phoneRooms)(nil)
	_ source.RoomInvites = (*phoneRooms)(nil)
)

// phoneRoomMembers is the registry's member list: the owner first, then each member.
func phoneRoomMembers(room *phoneRoomView) []source.ChatMember {
	members := []source.ChatMember{{Username: room.Account, Role: "owner"}}
	for _, m := range room.Members {
		if m.Role == "member" && m.Username != room.Account {
			members = append(members, m)
		}
	}
	return members
}
