package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A sandbox's room (Room UX v5): its wire types and the two ways to reach it.
//
//   the desktop window   main's room/room-chat.ts and room-invites-ipc.ts over
//                        the owner link (chat:*, room-invites:*), answers
//                        already shaped as ChatAnswer / RoomsWire; new
//                        messages pushed as chat:event (ChatEventChanged)
//   a machine's own page that machine's api/room over HTTP (remote-api.ts ·
//                        roomRead): RoomPage, shaped by app's room words
//
// Shared by the owner's side (P7) and a member's (P6): call these, do not wrap
// the channels again. The app's store (app/p7_room_store.go) holds the reads.

// RoomAuthor and RoomMessage are shared/room.ts' (role owner | guest | agent).
type RoomAuthor struct {
	Username string `json:"username"`
	Role     string `json:"role"`
}

type RoomMessage struct {
	ID     int64      `json:"id"`
	At     float64    `json:"at"`
	Author RoomAuthor `json:"author"`
	Text   string     `json:"text"`
	// Thought marks a shared idea line; ReplyTo the line it answers; Task a task snapshot.
	Thought bool      `json:"thought,omitempty"`
	ReplyTo int64     `json:"replyTo,omitempty"`
	Task    *RoomTask `json:"task,omitempty"`
}

// ChatMember and ChatRoomNow are shared/room-chat.ts'.
type ChatMember struct {
	Username string `json:"username"`
	Role     string `json:"role"` // owner | member
}

type ChatRoomNow struct {
	Role      string       `json:"role"` // owner | member: this account's place
	RoomID    *string      `json:"roomId"`
	DeviceID  *string      `json:"deviceId"`
	Owner     string       `json:"owner"`
	Workspace string       `json:"workspace"`
	State     string       `json:"state"` // open | ended
	Members   []ChatMember `json:"members"`
	Present   []string     `json:"present"`
	CardID    *string      `json:"cardId"`
	AgentName string       `json:"agentName"`
	Collab    bool         `json:"collab"`
	// WorkAgents are the agents that can take the room's tasks.
	WorkAgents []RoomWorkAgent `json:"workAgents,omitempty"`
}

// ChatRoomRead is a room and the messages said so far, oldest first.
type ChatRoomRead struct {
	Room     ChatRoomNow   `json:"room"`
	Messages []RoomMessage `json:"messages"`
}

// RoomRow is a room this account is in (chat:rooms).
type RoomRow struct {
	DeviceID  string       `json:"deviceId"`
	RoomID    string       `json:"roomId"`
	Owner     string       `json:"owner"`
	Workspace string       `json:"workspace"`
	State     string       `json:"state"`
	Role      string       `json:"role"`
	Members   []ChatMember `json:"members"`
}

// CollabNow is the owner's collaboration switch (chat:collab).
type CollabNow struct {
	Consent bool   `json:"consent"`
	Hosted  string `json:"hosted"` // verified | not_hosted | unknown
	On      bool   `json:"on"`
}

// MemberCard is shared/room-cards.ts' card a member may see (main parsed it):
// agent (Status), browser (URL, Title, Creator, Operable, Grantees — sent to
// the owner only) or note (Lines, Author). Raw is the card as sent.
type MemberCard struct {
	Kind     string   `json:"kind"`
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Status   string   `json:"status,omitempty"`
	URL      string   `json:"url,omitempty"`
	Title    string   `json:"title,omitempty"`
	Creator  string   `json:"creator,omitempty"`
	Operable bool     `json:"operable,omitempty"`
	Grantees []string `json:"grantees,omitempty"`
	Lines    int      `json:"lines,omitempty"`
	Author   *string  `json:"author,omitempty"`

	Raw json.RawMessage `json:"-"`
}

func (m *MemberCard) UnmarshalJSON(b []byte) error {
	type plain MemberCard
	var p plain
	if err := json.Unmarshal(b, &p); err != nil {
		return err
	}
	*m = MemberCard(p)
	m.Raw = append(json.RawMessage(nil), b...)
	return nil
}

type MemberCards struct {
	Workspace string       `json:"workspace"`
	Cards     []MemberCard `json:"cards"`
}

type MemberGrants struct {
	CardID   string   `json:"cardId"`
	Creator  string   `json:"creator"`
	Grantees []string `json:"grantees"`
}

// RoomInvite is what minting a link answers (shared/room-invites.ts): the only
// time its token is said. Kept in memory only.
type RoomInvite struct {
	Token     string  `json:"token"`
	URL       string  `json:"url"`
	ExpiresAt float64 `json:"expiresAt"`
}

// ChatAnswer is shared/room-chat.ts' { ok, value } | { ok:false, error }.
type ChatAnswer[T any] struct {
	OK    bool   `json:"ok"`
	Value T      `json:"value"`
	Error string `json:"error"`
}

// RoomsWire is shared/rooms-answer.ts': ok false says an error (or, from the
// invite handlers, a reason).
type RoomsWire[T any] struct {
	OK     bool   `json:"ok"`
	Value  T      `json:"value"`
	Error  string `json:"error"`
	Reason string `json:"reason"`
}

// ChatEventChanged is main's chat:event to a watching window:
// { deviceId, messages?, error? }.
const ChatEventChanged Kind = "chat-event"

// RoomRows is every room this account is in (main's chat:rooms): the one call
// the devices stop needs, so a reader may implement only this.
type RoomRows interface {
	ChatRooms(ctx context.Context) (ChatAnswer[[]RoomRow], error)
}

// RoomChat is the desktop's room calls (main/room/room-chat.ts,
// room-cards-client.ts); deviceID nil is never sent from here (that is a page's own).
type RoomChat interface {
	RoomRows
	ChatRoom(ctx context.Context, deviceID string, after int64) (ChatAnswer[ChatRoomRead], error)
	ChatPost(ctx context.Context, deviceID, text string) (ChatAnswer[RoomMessage], error)
	ChatSend(ctx context.Context, deviceID, text string) (ChatAnswer[RoomMessage], error)
	// ChatWatch starts (after) or stops (nil) chat:event pushes for a device.
	ChatWatch(ctx context.Context, deviceID string, after *int64) (bool, error)
	ChatShare(ctx context.Context, deviceID string, usernames []string) (ChatAnswer[[]string], error)
	ChatLeave(ctx context.Context, deviceID string) (ChatAnswer[bool], error)
	// ChatCollab reads (on nil) or sets the owner's switch; turning it on names ack.
	ChatCollab(ctx context.Context, deviceID string, on *bool, ack string) (ChatAnswer[CollabNow], error)
	ChatCards(ctx context.Context, deviceID string) (ChatAnswer[MemberCards], error)
	ChatCardGrant(ctx context.Context, deviceID, cardID, username string, on bool) (ChatAnswer[MemberGrants], error)
	// ChatCardCall is the member's card calls P6 draws (chat:card-thumb, -note,
	// -note-write, -note-new, -browse): the answer as main sent it.
	ChatCardCall(ctx context.Context, channel string, args ...any) (json.RawMessage, error)
}

// RoomInvites mints and revokes a room's invite link (room-invites:new, :revoke).
type RoomInvites interface {
	RoomInvitesNew(ctx context.Context, roomID string) (RoomsWire[RoomInvite], error)
	RoomInvitesRevoke(ctx context.Context, roomID, token string) (RoomsWire[bool], error)
}

// RoomPage is a machine's own page's room (remote-api.ts · roomRead/roomSay):
// one call on api/room and its status; status 0 when nothing answered.
type RoomPage interface {
	RoomCall(ctx context.Context, method, path string, in any) (status int, body json.RawMessage)
}

func roomAnswer[T any](o *Owner, ctx context.Context, channel string, args ...any) (T, error) {
	var out T
	b, err := o.invoke(ctx, channel, args...)
	if err != nil {
		return out, err
	}
	err = json.Unmarshal(b, &out)
	return out, err
}

func (o *Owner) ChatRooms(ctx context.Context) (ChatAnswer[[]RoomRow], error) {
	return roomAnswer[ChatAnswer[[]RoomRow]](o, ctx, "chat:rooms")
}

func (o *Owner) ChatRoom(ctx context.Context, deviceID string, after int64) (ChatAnswer[ChatRoomRead], error) {
	return roomAnswer[ChatAnswer[ChatRoomRead]](o, ctx, "chat:room", deviceID, after)
}

func (o *Owner) ChatPost(ctx context.Context, deviceID, text string) (ChatAnswer[RoomMessage], error) {
	return roomAnswer[ChatAnswer[RoomMessage]](o, ctx, "chat:post", deviceID, text)
}

func (o *Owner) ChatSend(ctx context.Context, deviceID, text string) (ChatAnswer[RoomMessage], error) {
	return roomAnswer[ChatAnswer[RoomMessage]](o, ctx, "chat:send", deviceID, text)
}

func (o *Owner) ChatWatch(ctx context.Context, deviceID string, after *int64) (bool, error) {
	var arg any
	if after != nil {
		arg = *after
	}
	return roomAnswer[bool](o, ctx, "chat:watch", deviceID, arg)
}

func (o *Owner) ChatShare(ctx context.Context, deviceID string, usernames []string) (ChatAnswer[[]string], error) {
	if usernames == nil {
		usernames = []string{}
	}
	return roomAnswer[ChatAnswer[[]string]](o, ctx, "chat:share", deviceID, usernames)
}

func (o *Owner) ChatLeave(ctx context.Context, deviceID string) (ChatAnswer[bool], error) {
	return roomAnswer[ChatAnswer[bool]](o, ctx, "chat:leave", deviceID)
}

func (o *Owner) ChatCollab(ctx context.Context, deviceID string, on *bool, ack string) (ChatAnswer[CollabNow], error) {
	if on == nil {
		return roomAnswer[ChatAnswer[CollabNow]](o, ctx, "chat:collab", deviceID)
	}
	var a any
	if ack != "" {
		a = ack
	}
	return roomAnswer[ChatAnswer[CollabNow]](o, ctx, "chat:collab", deviceID, *on, a)
}

func (o *Owner) ChatCards(ctx context.Context, deviceID string) (ChatAnswer[MemberCards], error) {
	return roomAnswer[ChatAnswer[MemberCards]](o, ctx, "chat:cards", deviceID)
}

func (o *Owner) ChatCardGrant(ctx context.Context, deviceID, cardID, username string, on bool) (ChatAnswer[MemberGrants], error) {
	return roomAnswer[ChatAnswer[MemberGrants]](o, ctx, "chat:card-grant", deviceID, cardID, username, on)
}

// roomCardChannels is what ChatCardCall may ask (room-cards-client.ts).
var roomCardChannels = map[string]bool{"chat:card-thumb": true, "chat:card-note": true, "chat:card-note-write": true, "chat:card-note-new": true, "chat:card-browse": true}

func (o *Owner) ChatCardCall(ctx context.Context, channel string, args ...any) (json.RawMessage, error) {
	if !roomCardChannels[channel] {
		return nil, errors.New("source: not a room card channel: " + channel)
	}
	return o.invoke(ctx, channel, args...)
}

func (o *Owner) RoomInvitesNew(ctx context.Context, roomID string) (RoomsWire[RoomInvite], error) {
	return roomAnswer[RoomsWire[RoomInvite]](o, ctx, "room-invites:new", roomID)
}

func (o *Owner) RoomInvitesRevoke(ctx context.Context, roomID, token string) (RoomsWire[bool], error) {
	return roomAnswer[RoomsWire[bool]](o, ctx, "room-invites:revoke", roomID, token)
}

// RoomCall is one api/room call on this machine (passive: a no is the room's, not a re-pair).
func (r *Remote) RoomCall(ctx context.Context, method, path string, in any) (int, json.RawMessage) {
	var out json.RawMessage
	r.mu.Lock()
	path = seated(path, r.seat)
	r.mu.Unlock()
	err := r.API.Do(ctx, method, path, in, &out)
	if err == nil {
		return 200, out
	}
	var he *api.HTTPError
	if errors.As(err, &he) {
		return he.Status, json.RawMessage(he.Body)
	}
	return 0, nil
}

// RoomMessagesPath is api/room/messages after a message id.
func RoomMessagesPath(after int64) string {
	return "/api/room/messages?after=" + url.QueryEscape(strconv.FormatInt(after, 10))
}
