package app

import (
	"context"
	"testing"
	"time"
)

// A reopened share sheet shows the invite link it minted, not CREATE A LINK; a revoked one is gone.
func TestP7RoomSheetKeepsItsLink(t *testing.T) {
	d, _ := p7RoomShot(t)
	s := d.s
	updates := make(chan func(), 32)
	s.ctx = context.Background()
	s.update = func(fn func()) { updates <- fn }
	pump := func(what string, done func() bool) {
		deadline := time.After(5 * time.Second * testSlow)
		for !done() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(5 * time.Millisecond):
			case <-deadline:
				t.Fatalf("waiting for %s", what)
			}
		}
	}
	s.p7RoomClock = func() float64 { return float64(time.Now().UnixMilli()) }
	room := s.p7Room.entries[roomKeyOf("box-2")].state.Room
	s.p7RoomNewLink(room)
	pump("the link", func() bool { return s.p7RoomUI.Link != nil })
	minted := s.p7RoomUI.Link.Token
	s.p7RoomSheetClose()
	s.p7RoomSheetOpen("box-2")
	if s.p7RoomUI.Link == nil || s.p7RoomUI.Link.Token != minted {
		t.Fatalf("the reopened sheet forgot its link: %+v", s.p7RoomUI.Link)
	}
	s.p7RoomRevokeLink(room)
	pump("the revoke", func() bool { return s.p7RoomUI.Link == nil && !s.p7RoomUI.LinkBusy })
	s.p7RoomSheetClose()
	s.p7RoomSheetOpen("box-2")
	if s.p7RoomUI.Link != nil {
		t.Fatalf("a revoked link came back: %+v", s.p7RoomUI.Link)
	}
}
