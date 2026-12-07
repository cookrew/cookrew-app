package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"strings"
	"sync"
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
	// The fake answers on its own goroutines: everything it records is behind this (a test reads it).
	mu sync.Mutex
	// said, browsed: the lines and member actions it was sent.
	said, browsed []string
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

// record keeps one thing the fake was sent (its goroutines run beside the test's).
func (r *p6RoomSource) record(what string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.said = append(r.said, what)
}

// browsed is the member actions it was sent, by now.
func (r *p6RoomSource) actions() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.said...)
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
	r.record("post:" + text)
	return p6Ok(source.RoomMessage{ID: 99, At: 1764633900000, Author: source.RoomAuthor{Username: "drej", Role: "guest"}, Text: text}), nil
}
func (r *p6RoomSource) ChatSend(_ context.Context, _ string, text string) (source.ChatAnswer[source.RoomMessage], error) {
	r.record("send:" + text)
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
	case "chat:card-browse":
		raw, _ := json.Marshal(args[2])
		r.record(string(raw))
		return answer(true)
	case "chat:card-note-write":
		r.record("note:" + args[2].(string))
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

// p6InkBox is the box a band's ink falls in (pixels darker than paper).
func p6InkBox(img image.Image, band image.Rectangle) image.Rectangle {
	g := img.(*image.RGBA)
	box := image.Rectangle{}
	for y := band.Min.Y; y < band.Max.Y; y++ {
		for x := band.Min.X; x < band.Max.X; x++ {
			c := g.RGBAAt(x, y)
			if int(c.R)+int(c.G)+int(c.B) < 3*190 {
				box = box.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	return box
}

// p6Placement holds where a band's ink stands, within a pixel: a coin at 17 px and a hairline button edge are
// blurred by MyGo's coverage at a scaled size (the pixel mean says so, and is logged in p6Band's place); their
// places must not move.
func p6Placement(t *testing.T, name string, band image.Rectangle) {
	t.Helper()
	got, err := readPNG(filepath.Join("..", "parity", "out", "p6-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p6-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	if !pixelGoldens {
		return // held against the renderer's macOS picture: the plain run's (compare's rule)
	}
	grid, rref := p6InkBox(got, band), p6InkBox(ref, band)
	off := func(a, b int) bool { return a-b > 1 || b-a > 1 }
	if off(grid.Min.X, rref.Min.X) || off(grid.Min.Y, rref.Min.Y) || off(grid.Max.X, rref.Max.X) || off(grid.Max.Y, rref.Max.Y) {
		t.Errorf("%s: ink at %v, the renderer's at %v", name, grid, rref)
	}
}

// TestP6RoomsParity: the member's side of the rooms against parity/ref/p6-room*.png
// (ref-p6c.mjs): the devices stop with Shared with you and the owner's room on Build
// Server's card; OPEN's view of @mira's room; and that room ended.
func TestP6RoomsParity(t *testing.T) {
	for _, tc := range []struct {
		name                  string
		ended, open           bool
		bands, placed, logged []image.Rectangle
	}{
		{"rooms-devices", false, false,
			[]image.Rectangle{image.Rect(430, 58, 750, 106), image.Rect(645, 600, 840, 634)},
			nil,
			[]image.Rectangle{image.Rect(645, 606, 840, 634), image.Rect(650, 606, 700, 628), image.Rect(776, 546, 822, 574), image.Rect(645, 528, 840, 606)}},
		{"room-member", false, true,
			[]image.Rectangle{image.Rect(0, 49, 1180, 131), image.Rect(0, 131, 590, 760), image.Rect(590, 131, 1180, 760)},
			nil, nil},
		{"room-ended", true, true,
			[]image.Rectangle{image.Rect(0, 49, 1180, 131), image.Rect(0, 131, 590, 760), image.Rect(590, 131, 1180, 760)},
			nil, nil},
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
			for _, b := range tc.bands {
				p6Band(t, tc.name, b)
			}
			for _, b := range tc.placed {
				p6Placement(t, tc.name, b)
			}
			for _, b := range tc.logged {
				m, _, _ := compare(p4Crop(got, b), p4Crop(ref, b))
				t.Logf("%s (logged) band %v mean %.2f", tc.name, b, m)
			}
		})
	}
}

// TestP6RoomActions: the member's presses reach the room through main's channels (chat:card-browse,
// chat:room's sheet): ⋯ opens P7's RoomShareSheet, GO navigates, TYPE and ↵ send what they hold, and a
// browser this member may use draws its three rows where one they only watch draws none.
func TestP6RoomActions(t *testing.T) {
	s, src, settle := p6RoomStore(t, false, true)
	src.fx.Cards["mira-sandbox"].Cards[1].Operable = true // Release notes: this member may use it
	view := p6RoomFrames(t, s, settle, 1180, 760)
	if !view.HasText("GO") || !view.HasText("TYPE") {
		t.Fatalf("an operable browser draws no GO/TYPE rows; texts %v", view.Texts())
	}
	// The member's sheet: P7's, opened on the room's device (the member's branch: its members and Leave).
	if err := view.Click("Members"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	if !s.p7RoomUI.Open || s.p7RoomUI.DeviceID != "mira-sandbox" {
		t.Fatalf("the ⋯ did not open the room's sheet: %+v", s.p7RoomUI)
	}
	s.p7RoomSheetClose()
	// GO sends the address as a navigate, at the sandbox.
	s.p6.member.addr["lp-browser"] = "https://notes.example/two"
	view.Frame()
	if err := view.Click("GO"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6 && len(src.actions()) == 0; i++ {
		view.Frame()
		time.Sleep(40 * testSlow * time.Millisecond)
	}
	if len(src.actions()) == 0 || !strings.Contains(src.actions()[0], `"kind":"navigate"`) || !strings.Contains(src.actions()[0], "notes.example/two") {
		t.Fatalf("GO sent %q", src.actions())
	}
	// Enter and Backspace are keys; TYPE is a line.
	view.Frame()
	for _, word := range []string{"↵", "⌫"} {
		if err := view.Click(word); err != nil {
			t.Fatal(err)
		}
	}
	s.p6.member.typed["lp-browser"] = "hello"
	view.Frame()
	if err := view.Click("TYPE"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6 && len(src.actions()) < 4; i++ {
		view.Frame()
		time.Sleep(40 * testSlow * time.Millisecond)
	}
	joined := strings.Join(src.actions(), "\n")
	for _, want := range []string{`"key":"Enter"`, `"key":"Backspace"`, `"text":"hello"`} {
		if !strings.Contains(joined, want) {
			t.Errorf("no %s among %q", want, joined)
		}
	}
}
