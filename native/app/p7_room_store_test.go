package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p7RoomFake is a desktop's room calls (RoomChat, RoomInvites) and a page's api/room (RoomPage).
type p7RoomFake struct {
	source.Source
	mu       sync.Mutex
	room     source.ChatRoomNow
	messages []source.RoomMessage
	answer   string // an error word every ChatRoom answers with, "" for the room
	reads    int
	afters   []int64
	watches  []string
	shared   [][]string
	left     int
	collab   source.CollabNow
	collabs  []string
	cards    []source.MemberCard
	grants   []string
	minted   int
	revoked  []string
	page     map[string]json.RawMessage // api/room paths → body; missing → 404
}

func (f *p7RoomFake) ChatRooms(context.Context) (source.ChatAnswer[[]source.RoomRow], error) {
	return source.ChatAnswer[[]source.RoomRow]{OK: true, Value: []source.RoomRow{}}, nil
}

func (f *p7RoomFake) ChatRoom(_ context.Context, _ string, after int64) (source.ChatAnswer[source.ChatRoomRead], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	f.afters = append(f.afters, after)
	if f.answer != "" {
		return source.ChatAnswer[source.ChatRoomRead]{Error: f.answer}, nil
	}
	var after2 []source.RoomMessage
	for _, m := range f.messages {
		if m.ID > after {
			after2 = append(after2, m)
		}
	}
	return source.ChatAnswer[source.ChatRoomRead]{OK: true, Value: source.ChatRoomRead{Room: f.room, Messages: after2}}, nil
}

func (f *p7RoomFake) ChatPost(context.Context, string, string) (source.ChatAnswer[source.RoomMessage], error) {
	return source.ChatAnswer[source.RoomMessage]{Error: "failed"}, nil
}
func (f *p7RoomFake) ChatSend(context.Context, string, string) (source.ChatAnswer[source.RoomMessage], error) {
	return source.ChatAnswer[source.RoomMessage]{Error: "failed"}, nil
}

func (f *p7RoomFake) ChatWatch(_ context.Context, id string, after *int64) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w := id + " stop"
	if after != nil {
		w = fmt.Sprint(id, " ", *after)
	}
	f.watches = append(f.watches, w)
	return true, nil
}

func (f *p7RoomFake) ChatShare(_ context.Context, _ string, names []string) (source.ChatAnswer[[]string], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shared = append(f.shared, names)
	members := []source.ChatMember{{Username: f.room.Owner, Role: "owner"}}
	for _, n := range names {
		members = append(members, source.ChatMember{Username: n, Role: "member"})
	}
	f.room.Members = members
	return source.ChatAnswer[[]string]{OK: true, Value: names}, nil
}

func (f *p7RoomFake) ChatLeave(context.Context, string) (source.ChatAnswer[bool], error) {
	f.mu.Lock()
	f.left++
	f.mu.Unlock()
	return source.ChatAnswer[bool]{OK: true, Value: true}, nil
}

func (f *p7RoomFake) ChatCollab(_ context.Context, _ string, on *bool, ack string) (source.ChatAnswer[source.CollabNow], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if on != nil {
		f.collabs = append(f.collabs, fmt.Sprint(*on, " ", ack))
		f.collab.On = *on
		f.collab.Consent = *on
	}
	return source.ChatAnswer[source.CollabNow]{OK: true, Value: f.collab}, nil
}

func (f *p7RoomFake) ChatCards(context.Context, string) (source.ChatAnswer[source.MemberCards], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return source.ChatAnswer[source.MemberCards]{OK: true, Value: source.MemberCards{Workspace: f.room.Workspace, Cards: f.cards}}, nil
}

func (f *p7RoomFake) ChatCardGrant(_ context.Context, _, cardID, user string, on bool) (source.ChatAnswer[source.MemberGrants], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.grants = append(f.grants, fmt.Sprint(cardID, " ", user, " ", on))
	for i := range f.cards {
		if f.cards[i].ID != cardID {
			continue
		}
		var next []string
		for _, g := range f.cards[i].Grantees {
			if g != user {
				next = append(next, g)
			}
		}
		if on {
			next = append(next, user)
		}
		f.cards[i].Grantees = next
		return source.ChatAnswer[source.MemberGrants]{OK: true, Value: source.MemberGrants{CardID: cardID, Grantees: next}}, nil
	}
	return source.ChatAnswer[source.MemberGrants]{Error: "failed"}, nil
}

func (f *p7RoomFake) ChatCardCall(context.Context, string, ...any) (json.RawMessage, error) {
	return nil, nil
}

func (f *p7RoomFake) RoomInvitesNew(context.Context, string) (source.RoomsWire[source.RoomInvite], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.minted++
	token := fmt.Sprintf("tok%040d", f.minted)
	return source.RoomsWire[source.RoomInvite]{OK: true, Value: source.RoomInvite{Token: token, URL: "https://console.cookrew.dev/invite#" + token, ExpiresAt: float64(time.Now().UnixMilli() + 24*3_600_000)}}, nil
}

func (f *p7RoomFake) RoomInvitesRevoke(_ context.Context, _, token string) (source.RoomsWire[bool], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.revoked = append(f.revoked, token)
	return source.RoomsWire[bool]{OK: true, Value: true}, nil
}

func (f *p7RoomFake) count() (int, []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.reads, append([]string{}, f.watches...)
}

func p7Msg(id int64, who, text string) source.RoomMessage {
	return source.RoomMessage{ID: id, At: float64(1796000000000 + id), Author: source.RoomAuthor{Username: who, Role: "guest"}, Text: text}
}

func p7TestRoom() source.ChatRoomNow {
	dev, rid, card := "box-2", "room-1", "scout-1"
	return source.ChatRoomNow{Role: "owner", RoomID: &rid, DeviceID: &dev, Owner: "drej", Workspace: "Ops", State: "open",
		Members: []source.ChatMember{{Username: "drej", Role: "owner"}, {Username: "mira", Role: "member"}}, Present: []string{"mira"},
		CardID: &card, AgentName: "Scout"}
}

// p7RoomRig is a store on src, its updates pumped by the test.
func p7RoomRig(t *testing.T, src source.Source) (*Store, chan func(), *ui.Tester) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 64)
	s := &Store{Skin: "ink", src: src, ctx: ctx, update: func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	}}
	return s, updates, nil
}

// p7Pump runs updates until done says so (deadline ×testSlow). done is also
// asked on its own tick: some of what it waits for (the fake's ChatWatch, on the
// store's own goroutine) lands with no update after it to wake the loop.
func p7Pump(t *testing.T, updates chan func(), what string, done func() bool) {
	t.Helper()
	deadline := time.After(5 * time.Second * testSlow)
	tick := time.NewTicker(5 * time.Millisecond)
	defer tick.Stop()
	for !done() {
		select {
		case fn := <-updates:
			fn()
		case <-tick.C:
		case <-deadline:
			t.Fatalf("waiting for %s", what)
		}
	}
}

// A device's room: read, watched, pushed into, an error kept over its words, let go when unlooked.
func TestP7RoomStoreDevice(t *testing.T) {
	f := &p7RoomFake{room: p7TestRoom(), messages: []source.RoomMessage{p7Msg(1, "mira", "hi"), p7Msg(2, "drej", "yo")}}
	s, updates, _ := p7RoomRig(t, f)
	key := roomKeyOf("box-2")
	look := func() p7RoomState { s.p7RoomPass(); return s.roomLook(key, "box-2") }
	if st := look(); st.Kind != "loading" {
		t.Fatalf("first look %q", st.Kind)
	}
	p7Pump(t, updates, "the room", func() bool { return look().Kind == "ready" })
	if st := look(); len(st.Messages) != 2 || st.Room.Owner != "drej" || st.Error != "" {
		t.Fatalf("ready: %+v", st)
	}
	p7Pump(t, updates, "the watch", func() bool { _, w := f.count(); return len(w) == 1 })
	// Pushed: merged by id, a repeat not doubled.
	s.p7RoomPushed(json.RawMessage(`{"deviceId":"box-2","messages":[{"id":2,"at":1,"author":{"username":"drej","role":"owner"},"text":"yo"},{"id":3,"at":2,"author":{"username":"mira","role":"guest"},"text":"ok"}]}`))
	s.p7RoomPushed(json.RawMessage(`{"deviceId":"other","messages":[{"id":9,"at":2,"author":{"username":"x","role":"guest"},"text":"no"}]}`))
	if st := look(); len(st.Messages) != 3 || st.Messages[2].Text != "ok" {
		t.Fatalf("pushed: %+v", st.Messages)
	}
	// heard: shown at once.
	s.roomHeard(key, p7Msg(4, "drej", "mine"))
	if st := look(); len(st.Messages) != 4 {
		t.Fatalf("heard: %d", len(st.Messages))
	}
	// A later read that fails keeps the words, with why.
	f.mu.Lock()
	f.answer = "offline"
	f.mu.Unlock()
	s.p7RoomApply(key, &source.ChatAnswer[source.ChatRoomRead]{Error: "offline"})
	if st := look(); st.Kind != "ready" || st.Error != "offline" || len(st.Messages) != 4 {
		t.Fatalf("error over words: %+v", st)
	}
	// An ended room says so.
	ended := p7TestRoom()
	ended.State = "ended"
	s.p7RoomApply(key, &source.ChatAnswer[source.ChatRoomRead]{OK: true, Value: source.ChatRoomRead{Room: ended}})
	if st := look(); st.Error != "room_ended" {
		t.Fatalf("ended: %+v", st)
	}
	// Two frames with no look: let go, and unwatched.
	s.p7RoomPass()
	s.p7RoomPass()
	if _, held := s.p7Room.entries[key]; held {
		t.Fatal("an unlooked room is still held")
	}
	deadline := time.Now().Add(5 * time.Second * testSlow)
	for {
		if _, w := f.count(); len(w) == 2 && w[1] == "box-2 stop" {
			break
		}
		if time.Now().After(deadline) {
			_, w := f.count()
			t.Fatalf("watches %v", w)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// No room: said once, not asked again for this page.
func TestP7RoomStoreNoRoom(t *testing.T) {
	f := &p7RoomFake{answer: "no_room"}
	s, updates, _ := p7RoomRig(t, f)
	key := roomKeyOf("box-2")
	look := func() p7RoomState { s.p7RoomPass(); return s.roomLook(key, "box-2") }
	look()
	p7Pump(t, updates, "no room", func() bool { return look().Kind == "none" })
	s.p7RoomPass()
	s.p7RoomPass()
	if st := look(); st.Kind != "none" {
		t.Fatalf("relooked: %q", st.Kind)
	}
	time.Sleep(50 * time.Millisecond)
	if n, _ := f.count(); n != 1 {
		t.Fatalf("asked %d times", n)
	}
}

// p7PageFake is a machine's own page (source.RoomPage).
type p7PageFake struct {
	parityDeskSource
	mu    sync.Mutex
	paths []string
	room  string
	pages map[int64][]source.RoomMessage
}

func (p *p7PageFake) RoomCall(_ context.Context, method, path string, _ any) (int, json.RawMessage) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.paths = append(p.paths, method+" "+path)
	if path == "/api/room" {
		if p.room == "" {
			return 404, json.RawMessage(`{"error":"no room"}`)
		}
		return 200, json.RawMessage(p.room)
	}
	var after int64
	fmt.Sscanf(strings.TrimPrefix(path, "/api/room/messages?after="), "%d", &after)
	b, _ := json.Marshal(map[string]any{"messages": p.pages[after]})
	return 200, b
}

// A machine's own page: api/room as its owner, its messages page by page; the card it names is the room's.
func TestP7RoomStorePage(t *testing.T) {
	var first, second []source.RoomMessage
	for i := int64(1); i <= 200; i++ {
		first = append(first, p7Msg(i, "mira", "m"))
	}
	second = []source.RoomMessage{p7Msg(201, "mira", "last")}
	p := &p7PageFake{room: `{"owner":"drej","members":[{"username":"mira","role":"member"}],"workspace":"Ops","cardId":"scout-1","agent":{"name":"Scout"}}`,
		pages: map[int64][]source.RoomMessage{0: first, 200: second}}
	s, updates, _ := p7RoomRig(t, p)
	look := func() *p7CardRoom { s.p7RoomPass(); return s.p7CardRoom("scout-1", "Scout") }
	p7Pump(t, updates, "the page's room", func() bool { return look() != nil })
	cr := look()
	if len(cr.Messages) != 201 || cr.Room.Role != "owner" || cr.Room.Members[0].Username != "drej" || cr.Key != "here:0" {
		t.Fatalf("card room: %d %+v", len(cr.Messages), cr.Room)
	}
	if s.p7CardRoom("other", "Other") != nil {
		t.Fatal("another card is not the room's")
	}
	// A desktop's own window never asks.
	d, _, _ := p7RoomRig(t, parityDeskSource{})
	d.p7RoomPass()
	if d.p7CardRoom("scout-1", "Scout") != nil || len(d.p7Room.entries) != 0 {
		t.Fatal("a desktop's own card asked for a room")
	}
	// No room on the page: none, and not asked again.
	np := &p7PageFake{}
	n, nu, _ := p7RoomRig(t, np)
	n.p7RoomPass()
	n.p7CardRoom("scout-1", "Scout")
	p7Pump(t, nu, "none", func() bool { n.p7RoomPass(); return n.roomLook("here:0", "").Kind == "none" })
}

// p7SlowRoomPage answers api/room only once the first messages page was asked for: a read that
// waits for the room's info before asking for its messages never finishes.
type p7SlowRoomPage struct {
	*p7PageFake
	asked chan struct{}
	once  sync.Once
}

func (p *p7SlowRoomPage) RoomCall(ctx context.Context, method, path string, body any) (int, json.RawMessage) {
	if path == "/api/room" {
		select {
		case <-p.asked:
		case <-ctx.Done():
			return 0, nil
		}
	} else {
		p.once.Do(func() { close(p.asked) })
	}
	return p.p7PageFake.RoomCall(ctx, method, path, body)
}

// The page's room and its first messages are asked at once: one sandbox round trip, not two.
func TestP7RoomPageReadAsksInfoAndMessagesTogether(t *testing.T) {
	page := &p7SlowRoomPage{asked: make(chan struct{}), p7PageFake: &p7PageFake{
		room:  `{"owner":"drej","members":[],"workspace":"Ops","cardId":"scout-1","agent":{"name":"Scout"}}`,
		pages: map[int64][]source.RoomMessage{0: {p7Msg(1, "mira", "hi")}},
	}}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	read := p7RoomPageRead(ctx, page, 0)
	if !read.OK || len(read.Value.Messages) != 1 {
		t.Fatalf("read: %+v", read)
	}
}

// The fake's state as the test may read it: a write from the sheet's goroutines
// (RoomInvitesNew, ChatCollab, …) is always behind the same mutex.
func (f *p7RoomFake) mintedCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.minted
}

func (f *p7RoomFake) revokedList() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.revoked...)
}

func (f *p7RoomFake) sharedLists() [][]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := [][]string{}
	for _, one := range f.shared {
		out = append(out, append([]string{}, one...))
	}
	return out
}

func (f *p7RoomFake) collabCalls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.collabs...)
}

func (f *p7RoomFake) grantCalls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.grants...)
}

// collabNow is the switch as the fake holds it now (never a pointer into it).
func (f *p7RoomFake) collabNow() source.CollabNow {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.collab
}
