package app

import (
	"context"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

func p7DevRow(id, role, state string) source.RoomRow {
	return source.RoomRow{DeviceID: id, RoomID: "r-" + id, Owner: "drej", Workspace: "Ops " + id, State: state, Role: role,
		Members: []source.ChatMember{{Username: "drej", Role: "owner"}}}
}

func TestP7RoomsChoose(t *testing.T) {
	rows := []source.RoomRow{p7DevRow("Box-2", "owner", "open"), p7DevRow("box-3", "member", "open"), p7DevRow("box-4", "member", "ended"), p7DevRow("box-5", "owner", "ended")}
	if r := p7RoomOfMachine(rows, "BOX-2"); r == nil || r.Workspace != "Ops Box-2" {
		t.Fatalf("by id, any case: %+v", r)
	}
	if p7RoomOfMachine(rows, "box-9") != nil {
		t.Fatal("a machine with no room has none")
	}
	// The card draws this account's own room only.
	if r := p7RoomsOwn(rows, "box-2"); r == nil || r.Role != "owner" {
		t.Fatalf("own: %+v", r)
	}
	if p7RoomsOwn(rows, "box-3") != nil {
		t.Fatal("another account's room is not this machine's own")
	}
	// A room on a sandbox with no room at all: nil, and the caller says sandbox instead.
	if p7RoomsOwn(rows, "box-8") != nil {
		t.Fatal("no row, no room")
	}
	shared := p7RoomsShared(rows)
	if len(shared) != 1 || shared[0].DeviceID != "box-3" {
		t.Fatalf("shared with you: %+v", shared)
	}
	if s := p7RoomsShared(nil); s == nil || len(s) != 0 {
		t.Fatalf("none: %#v", s)
	}
}

// The devices stop: read on entering, again on a sheet closing, and not while it is away.
func TestP7RoomsStop(t *testing.T) {
	f := &p7RoomsFake{rows: []source.RoomRow{p7DevRow("box-2", "owner", "open")}}
	s, updates, _ := p7RoomRig(t, f)
	s.p7RoomsShow(true)
	p7Pump(t, updates, "the rooms", func() bool { return len(s.p7Devices.rows) == 1 })
	if n := f.calls(); n != 1 {
		t.Fatalf("read %d times on entering", n)
	}
	// Still showing: no read.
	s.p7RoomsShow(true)
	if f.calls() != 1 {
		t.Fatal("read again while it was already showing")
	}
	// A sheet closes: read again.
	s.p7RoomsAgain()
	p7Pump(t, updates, "the sheet's read", func() bool { return f.calls() == 2 })
	// Away: a close reads nothing.
	s.p7RoomsShow(false)
	s.p7RoomsAgain()
	if f.calls() != 2 {
		t.Fatal("read while the stop was away")
	}
	// Back: a read.
	s.p7RoomsShow(true)
	p7Pump(t, updates, "back on the stop", func() bool { return f.calls() == 3 })
	// A failed read keeps the rows.
	f.fail()
	s.p7RoomsAgain()
	p7Pump(t, updates, "the failed read", func() bool { return f.calls() == 4 })
	if len(s.p7Devices.rows) != 1 {
		t.Fatalf("a failed read lost the rooms: %+v", s.p7Devices.rows)
	}
}

// A member's room open in this window, and the dock's step-aside.
func TestP7MemberPlace(t *testing.T) {
	s, _, _ := p7RoomRig(t, parityDeskSource{})
	if s.p7MemberPlace() != nil {
		t.Fatal("none open")
	}
	row := p7DevRow("box-3", "member", "open")
	s.p7MemberPlaceOpen(row)
	if open := s.p7MemberPlace(); open == nil || open.DeviceID != "box-3" {
		t.Fatalf("open: %+v", open)
	}
	s.p7MemberPlaceClose()
	if s.p7MemberPlace() != nil {
		t.Fatal("closed")
	}
	s.p7MemberPlaceClose() // closing none is nothing
}

// p7RoomsFake answers chat:rooms, failing when asked to (read from the store's goroutine).
type p7RoomsFake struct {
	source.Source
	mu    sync.Mutex
	rows  []source.RoomRow
	fails bool
	reads int
}

func (f *p7RoomsFake) ChatRooms(context.Context) (source.ChatAnswer[[]source.RoomRow], error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.fails {
		return source.ChatAnswer[[]source.RoomRow]{Error: "offline"}, nil
	}
	return source.ChatAnswer[[]source.RoomRow]{OK: true, Value: f.rows}, nil
}

func (f *p7RoomsFake) calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.reads
}

func (f *p7RoomsFake) fail() {
	f.mu.Lock()
	f.fails = true
	f.mu.Unlock()
}
