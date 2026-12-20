package app

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
)

// phoneRoomsFake is the registry and the sandbox as the phone's lines reach them.
type phoneRoomsFake struct {
	mu      sync.Mutex
	asked   []string
	members []string
}

func (f *phoneRoomsFake) registry(_ context.Context, method, path string, body any) (int, json.RawMessage) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, "registry "+method+" "+path)
	view := func() map[string]any {
		ms := []map[string]any{{"username": "anvztor", "role": "owner"}}
		for _, m := range f.members {
			ms = append(ms, map[string]any{"username": m, "role": "member"})
		}
		return map[string]any{"id": "room-1", "deviceId": "sbx-1", "account": "anvztor", "workspace": "anvztor's workspace", "owner": "anvztor",
			"members": ms, "state": "open", "createdAt": 1, "endsAt": 2, "lastMessageAt": 0}
	}
	switch {
	case method == "GET" && path == "/v2/me/rooms":
		other := map[string]any{"id": "room-9", "deviceId": "sbx-9", "account": "mira", "workspace": "x", "owner": "mira", "members": []any{}, "state": "open"}
		b, _ := json.Marshal(map[string]any{"rooms": []any{view(), other}})
		return 200, b
	case method == "PUT" && path == "/v2/rooms/room-1/members":
		raw, _ := json.Marshal(body)
		var in struct{ Usernames []string }
		json.Unmarshal(raw, &in)
		f.members = in.Usernames
		b, _ := json.Marshal(view())
		return 200, b
	case method == "POST" && path == "/v2/rooms/room-1/invites":
		return 201, json.RawMessage(`{"token":"t1","url":"https://x/i/t1","expiresAt":5}`)
	}
	return 404, json.RawMessage(`{"error":"not_found"}`)
}

func (f *phoneRoomsFake) machine(_ context.Context, deviceID, method, route string, body []byte) (int, json.RawMessage) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, deviceID+" "+method+" "+route)
	switch {
	case route == "api/room":
		return 200, json.RawMessage(`{"id":"room-1","owner":"anvztor","workspace":"anvztor's workspace","state":"open","members":[],"agent":{"name":"Conductor"}}`)
	case strings.HasPrefix(route, "api/room/messages?after="):
		return 200, json.RawMessage(`{"messages":[{"id":1,"at":1,"author":{"username":"anvztor","role":"owner"},"text":"hi"}]}`)
	case route == "api/room/messages" && method == "POST":
		return 201, json.RawMessage(`{"message":{"id":2,"at":2,"author":{"username":"anvztor","role":"owner"},"text":"yo"}}`)
	case route == "api/room/collab":
		return 200, json.RawMessage(`{"consent":true,"hosted":"verified","on":false}`)
	}
	return 404, json.RawMessage(`{"error":"not_found"}`)
}

func phoneRoomsRig() (*phoneRooms, *phoneRoomsFake) {
	f := &phoneRoomsFake{}
	return newPhoneRooms(phoneRoomsDeps{Registry: f.registry, Machine: f.machine, Username: func() string { return "anvztor" }}), f
}

// The phone's own sandbox: its room read from the sandbox, who is in it from the registry,
// a line said, members shared, a link minted; another account's room is not the owner's.
func TestPhoneRoomsOwnersSandbox(t *testing.T) {
	p, f := phoneRoomsRig()
	ctx := context.Background()
	read, _ := p.ChatRoom(ctx, "sbx-1", 0)
	if !read.OK || read.Value.Room.Role != "owner" || read.Value.Room.Owner != "anvztor" || len(read.Value.Messages) != 1 {
		t.Fatalf("room: %+v", read)
	}
	if got, _ := p.ChatRoom(ctx, "sbx-9", 0); got.OK || got.Error != "no_room" {
		t.Fatalf("another account's room: %+v", got)
	}
	if said, _ := p.ChatPost(ctx, "sbx-1", "yo"); !said.OK || said.Value.ID != 2 {
		t.Fatalf("post: %+v", said)
	}
	shared, _ := p.ChatShare(ctx, "sbx-1", []string{"mira"})
	if !shared.OK || len(shared.Value) != 1 || shared.Value[0] != "mira" {
		t.Fatalf("share: %+v", shared)
	}
	rows, _ := p.ChatRooms(ctx)
	if !rows.OK || len(rows.Value) != 2 || rows.Value[0].Role != "owner" || len(rows.Value[0].Members) != 2 || rows.Value[0].Members[1].Username != "mira" {
		t.Fatalf("rows after share: %+v", rows)
	}
	// A room another account shared with this one is a member's row: the Room panel's Shared with you.
	if theirs := p7RoomsShared(rows.Value); len(theirs) != 1 || theirs[0].DeviceID != "sbx-9" || theirs[0].Owner != "mira" {
		t.Fatalf("shared with you: %+v", theirs)
	}
	if c, _ := p.ChatCollab(ctx, "sbx-1", nil, ""); !c.OK || !c.Value.Consent {
		t.Fatalf("collab: %+v", c)
	}
	if inv, _ := p.RoomInvitesNew(ctx, "room-1"); !inv.OK || inv.Value.Token != "t1" {
		t.Fatalf("invite: %+v", inv)
	}
	for _, a := range f.asked {
		if strings.Contains(a, "sbx-9") {
			t.Fatalf("another account's sandbox was asked: %s", a)
		}
	}
}

// THE SHARE SHEET ON THE PHONE (owner 12-19: "In this room · That did not work. Try again."):
// a store whose source has no room calls (the phone's Remote) reads its own sandbox's room
// through Store.Rooms, and the sheet is the owner's.
func TestPhoneShareSheetReadsTheOwnersRoom(t *testing.T) {
	p, _ := phoneRoomsRig()
	s, updates, _ := p7RoomRig(t, parityDeskSource{})
	s.Rooms = p
	s.p7RoomSheetOpen("sbx-1")
	key := roomKeyOf("sbx-1")
	look := func() p7RoomState { s.p7RoomPass(); return s.roomLook(key, "sbx-1") }
	p7Pump(t, updates, "the room", func() bool { return look().Kind == "ready" })
	if st := look(); st.Room.Role != "owner" || st.Room.Workspace != "anvztor's workspace" {
		t.Fatalf("the sheet's room: %+v", st)
	}
	p7Pump(t, updates, "the collaboration switch", func() bool { return s.p7RoomUI.Collab != nil })
}

// An INVITE's member is in the room's next read: who is in it is the registry's list, not
// the sandbox's (a minute old, it named nobody new).
func TestPhoneRoomsMembersAreTheRegistrys(t *testing.T) {
	p, _ := phoneRoomsRig()
	ctx := context.Background()
	if shared, _ := p.ChatShare(ctx, "sbx-1", []string{"mira"}); !shared.OK {
		t.Fatalf("share: %+v", shared)
	}
	read, _ := p.ChatRoom(ctx, "sbx-1", 0)
	ms := read.Value.Room.Members
	if !read.OK || len(ms) != 2 || ms[0].Username != "anvztor" || ms[0].Role != "owner" || ms[1].Username != "mira" || ms[1].Role != "member" {
		t.Fatalf("members after the invite: %+v", ms)
	}
}
