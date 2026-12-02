package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p6RoomSource is the desk's fixture with the room calls answered from
// parity/p6-rooms.json, as ref-p6c.mjs patches the renderer's bridge.
type p6RoomSource struct {
	p2DeskSource
	fx    p6RoomsFixture
	ended bool
	said  []string
}

type p6RoomsFixture struct {
	Rooms    []source.RoomRow                      `json:"rooms"`
	Room     map[string]source.ChatRoomNow         `json:"room"`
	Messages map[string][]source.RoomMessage       `json:"messages"`
	Cards    map[string]source.MemberCards         `json:"cards"`
	Thumb    json.RawMessage                       `json:"thumb"`
	Notes    map[string]map[string]json.RawMessage `json:"notes"`
}

func p6LoadRooms(t *testing.T) p6RoomsFixture {
	raw, err := os.ReadFile(filepath.Join("..", "parity", "p6-rooms.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx p6RoomsFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	return fx
}

func p6Ok[T any](v T) source.ChatAnswer[T] { return source.ChatAnswer[T]{OK: true, Value: v} }

func (r *p6RoomSource) ChatRooms(context.Context) (source.ChatAnswer[[]source.RoomRow], error) {
	return p6Ok(r.fx.Rooms), nil
}
func (r *p6RoomSource) ChatRoom(_ context.Context, id string, after int64) (source.ChatAnswer[source.ChatRoomRead], error) {
	room, found := r.fx.Room[id]
	if !found {
		return source.ChatAnswer[source.ChatRoomRead]{Error: "no_room"}, nil
	}
	if r.ended {
		room.State = "ended"
	}
	var msgs []source.RoomMessage
	for _, m := range r.fx.Messages[id] {
		if m.ID > after {
			msgs = append(msgs, m)
		}
	}
	return p6Ok(source.ChatRoomRead{Room: room, Messages: msgs}), nil
}
func (r *p6RoomSource) ChatPost(_ context.Context, _ string, text string) (source.ChatAnswer[source.RoomMessage], error) {
	r.said = append(r.said, "post:"+text)
	return p6Ok(source.RoomMessage{ID: 99, At: 1764633900000, Author: source.RoomAuthor{Username: "drej", Role: "guest"}, Text: text}), nil
}
func (r *p6RoomSource) ChatSend(_ context.Context, _ string, text string) (source.ChatAnswer[source.RoomMessage], error) {
	r.said = append(r.said, "send:"+text)
	return source.ChatAnswer[source.RoomMessage]{Error: "agent_owner_only"}, nil
}
func (r *p6RoomSource) ChatWatch(context.Context, string, *int64) (bool, error) { return true, nil }
func (r *p6RoomSource) ChatShare(context.Context, string, []string) (source.ChatAnswer[[]string], error) {
	return source.ChatAnswer[[]string]{Error: "failed"}, nil
}
func (r *p6RoomSource) ChatLeave(context.Context, string) (source.ChatAnswer[bool], error) {
	return p6Ok(true), nil
}
func (r *p6RoomSource) ChatCollab(context.Context, string, *bool, string) (source.ChatAnswer[source.CollabNow], error) {
	return source.ChatAnswer[source.CollabNow]{Error: "failed"}, nil
}
func (r *p6RoomSource) ChatCards(_ context.Context, id string) (source.ChatAnswer[source.MemberCards], error) {
	return p6Ok(r.fx.Cards[id]), nil
}
func (r *p6RoomSource) ChatCardGrant(context.Context, string, string, string, bool) (source.ChatAnswer[source.MemberGrants], error) {
	return source.ChatAnswer[source.MemberGrants]{Error: "failed"}, nil
}
func (r *p6RoomSource) ChatCardCall(_ context.Context, channel string, args ...any) (json.RawMessage, error) {
	answer := func(v any) (json.RawMessage, error) { return json.Marshal(map[string]any{"ok": true, "value": v}) }
	switch channel {
	case "chat:card-thumb":
		return answer(r.fx.Thumb)
	case "chat:card-note":
		return answer(r.fx.Notes[args[1].(string)])
	case "chat:card-note-write":
		r.said = append(r.said, "note:"+args[2].(string))
		return answer(map[string]any{"id": args[1], "name": "Launch checklist", "content": args[2], "author": "drej"})
	}
	return json.Marshal(map[string]any{"ok": false, "error": "failed"})
}

var _ source.RoomChat = (*p6RoomSource)(nil)

// p6RoomStore is the desk with the rooms of p6-rooms.json: on its devices stop, or in @mira's room.
func p6RoomStore(t *testing.T, ended, open bool) (*Store, *p6RoomSource, func()) {
	s, settle := p6Store(t, StopDevices)
	src := &p6RoomSource{p2DeskSource: s.src.(p2DeskSource), fx: p6LoadRooms(t), ended: ended}
	s.src = src
	if open {
		for _, r := range src.fx.Rooms {
			if r.Role == "member" {
				s.p7MemberPlaceOpen(r)
			}
		}
	}
	return s, src, settle
}

// p6RoomFrames draws until the chained reads have landed (rooms, the room, its cards, a picture, a note).
func p6RoomFrames(t *testing.T, s *Store, settle func(), w, h int) *ui.Tester {
	t.Helper()
	view := ui.NewTester(s.View, w, h)
	for i := 0; i < 6; i++ {
		view.Frame()
		time.Sleep(40 * testSlow * time.Millisecond)
		settle()
	}
	view.Frame()
	view.Frame()
	return view
}

// TestP6RoomsParity: the member's side of the rooms against parity/ref/p6-room*.png
// (ref-p6c.mjs): the devices stop with Shared with you and the owner's room on Build
// Server's card; OPEN's view of @mira's room; and that room ended.
func TestP6RoomsParity(t *testing.T) {
	for _, tc := range []struct {
		name        string
		ended, open bool
		// hold: the bands this lane holds (the stage, the member's two columns, Shared with you);
		// log: bands whose ink is a pending piece (P7's RoomAvatar/RoomMembers) or a font raster
		// this lane does not own — measured every run, not hidden.
		hold, log []image.Rectangle
	}{
		{"rooms-devices", false, false,
			[]image.Rectangle{image.Rect(430, 58, 750, 106)},
			[]image.Rectangle{image.Rect(645, 606, 840, 634)}},
		{"room-member", false, true,
			[]image.Rectangle{image.Rect(0, 131, 590, 760), image.Rect(590, 131, 1180, 760)},
			[]image.Rectangle{image.Rect(0, 49, 1180, 131)}},
		{"room-ended", true, true,
			[]image.Rectangle{image.Rect(0, 131, 590, 760), image.Rect(590, 131, 1180, 760)},
			[]image.Rectangle{image.Rect(0, 49, 1180, 131)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _, settle := p6RoomStore(t, tc.ended, tc.open)
			view := p6RoomFrames(t, s, settle, 1180, 760)
			got := view.Image()
			writePNG(t, filepath.Join("..", "parity", "out", "p6-"+tc.name+".png"), got)
			ref, err := readPNG(filepath.Join("..", "parity", "ref", "p6-"+tc.name+".png"))
			if err != nil {
				t.Fatal(err)
			}
			sub, ok := ref.(interface {
				SubImage(image.Rectangle) image.Image
			})
			if !ok {
				t.Fatal("reference has no SubImage")
			}
			stage := image.Rect(0, 49, 1180, 760)
			m, o, _ := compare(got.SubImage(stage), sub.SubImage(stage))
			t.Logf("%-14s stage mean %.2f, %.1f%% off", tc.name, m, o*100)
			if m > 4.5 || o > 0.06 {
				t.Errorf("%s drifted from the renderer: mean %.2f, off %.1f%%", tc.name, m, o*100)
			}
			for _, b := range tc.hold {
				p6Band(t, tc.name, b)
			}
			for _, b := range tc.log {
				band, _, _ := compare(p4Crop(got, b), p4Crop(ref, b))
				t.Logf("%s (logged) band %v mean %.2f", tc.name, b, band)
			}
		})
	}
}
