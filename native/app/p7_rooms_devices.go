package app

import (
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// ROOMS AT THE DEVICES STOP (use-devices-rooms.tsx, MachineRoomRow.tsx ·
// roomOfMachine): one read of every room this account is in (main's chat:rooms,
// source.RoomChat.ChatRooms), kept while the stop shows, read again every
// minute and when a sheet closes.
//
//   p7RoomsOwn(rows, machine)   the room row on this account's own sandbox's
//                               card (its own room only: a member's is on
//                               Shared with you)
//   p7RoomsShared(rows)         others' rooms, open: the Shared with you shelf
//
// The picture is P6's; this is the read and the two choices. P4's console
// SelectedSandbox parses the registry's /v2/me/rooms (p4RoomViews) — a
// different answer, not these rows.

// p7RoomsEvery is ROOMS_EVERY_MS: how often the rooms are read again while the stop shows.
const p7RoomsEvery = 60 * time.Second

type p7DevicesRooms struct {
	rows []source.RoomRow
	// showing is the stop as it last told us; started once, its clock runs while it shows.
	showing, started bool
}

// p7RoomOfMachine is roomOfMachine: the room on this machine, by its id, any case.
func p7RoomOfMachine(rows []source.RoomRow, machineID string) *source.RoomRow {
	id := strings.ToLower(machineID)
	for i := range rows {
		if strings.ToLower(rows[i].DeviceID) == id {
			return &rows[i]
		}
	}
	return nil
}

// p7RoomsOwn is useDevicesRooms' actionOf choice: this machine's own room, or nil.
func p7RoomsOwn(rows []source.RoomRow, machineID string) *source.RoomRow {
	if r := p7RoomOfMachine(rows, machineID); r != nil && r.Role == "owner" {
		return r
	}
	return nil
}

// p7RoomsShared is MemberRoomsShelf's list: others' rooms that are open.
func p7RoomsShared(rows []source.RoomRow) []source.RoomRow {
	out := []source.RoomRow{}
	for _, r := range rows {
		if r.Role == "member" && r.State == "open" {
			out = append(out, r)
		}
	}
	return out
}

// p7RoomsShow is `showing`: entered, the rooms are read now; the stop's minute runs while it shows.
func (s *Store) p7RoomsShow(showing bool) {
	d := &s.p7Devices
	if d.showing == showing {
		return
	}
	d.showing = showing
	if !showing {
		return
	}
	s.p7RoomsRead()
	if d.started || s.ctx == nil || s.update == nil {
		return
	}
	d.started = true
	ctx := s.ctx
	go func() {
		t := time.NewTicker(p7RoomsEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.update(func() {
					if s.p7Devices.showing {
						s.p7RoomsRead()
					}
				})
			}
		}
	}()
}

// p7RoomsAgain is the sheet closing: read them again now.
func (s *Store) p7RoomsAgain() {
	if s.p7Devices.showing {
		s.p7RoomsRead()
	}
}

// p7RoomsRead is one read: in the background, applied on the UI's own turn.
func (s *Store) p7RoomsRead() {
	chat, ok := s.src.(source.RoomRows)
	if !ok || s.ctx == nil || s.update == nil {
		return
	}
	ctx := s.ctx
	d := &s.p7Devices
	go func() {
		a, err := chat.ChatRooms(ctx)
		if err != nil || ctx.Err() != nil {
			return
		}
		s.update(func() {
			if !a.OK {
				return // a failed read keeps the rooms last known
			}
			d.rows = a.Value
			if d.rows == nil {
				d.rows = []source.RoomRow{}
			}
		})
	}()
}
