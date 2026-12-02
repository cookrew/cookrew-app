package app

import (
	"image"
	"testing"
	"time"
)

func TestP7GuestShareParity(t *testing.T) {
	desk, _ := p7RoomShot(t)
	s, settle := p6Store(t, StopDevices)
	guest, settleGuest := p6Store(t, StopWorkspaces)
	const device = "0b1d2c3e-4f50-4a61-8b72-9c83d4e5f601"
	fake := desk.p7RoomFake
	fake.Source, fake.cards = s.src, nil
	fake.room.DeviceID = new(device)
	s.src = fake
	guest.p6.guestIn = true
	guest.PathRelayed, guest.PathMachines, guest.PathDesktop = true, true, "Build Box"
	visit := &p6Guest{id: device, name: "Build Box", state: "open", st: guest}
	s.p6.guest = visit
	s.p7Inside = &p7RemoteRoute{device: "Build Box"}
	s.p4WireGuest(visit, guest)
	guest.p4ReportShare()
	settle()
	if s.p4GuestSheetOwner() != device {
		t.Fatal("SHARE did not open the window's sheet for the guest")
	}
	// Seed the room read as in p7RoomShot. The SHARE report opens the real
	// sheet and its collaboration and browser reads still run through the updater.
	s.p7Room.entries = desk.s.p7Room.entries
	entry := s.p7Room.entries[roomKeyOf("box-2")]
	delete(s.p7Room.entries, roomKeyOf("box-2"))
	entry.deviceID, entry.state.Room = device, fake.room
	s.p7Room.entries[roomKeyOf(device)] = entry
	deadline := time.Now().Add(5 * time.Second * testSlow)
	for s.p7RoomUI.Collab == nil || !s.p7RoomUI.CardsKnown {
		if time.Now().After(deadline) {
			t.Fatal("guest sheet did not finish loading")
		}
		time.Sleep(5 * time.Millisecond * testSlow)
		settle()
	}
	p6Draw(t, s, func() { settle(); settleGuest() }, "guest-share", 1180, 760, image.Rect(0, 0, 1180, 760), 4.5, .06)
	p6Band(t, "guest-share", image.Rect(380, 16, 800, 744))
	p6Band(t, "guest-share", image.Rect(0, 0, 380, 49)) // the host's route stays bright
}
