package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The sandboxes come first, the own devices right under them, each side in its order.
func TestDockSandboxesFirst(t *testing.T) {
	mac := &Machine{ID: "mac", Local: true}
	far := &Machine{ID: "far"}
	sbx := &Machine{ID: "sbx", sandboxDevice: true}
	sandboxes, devices := dockSandboxesFirst([]*Machine{mac, far, sbx})
	if len(sandboxes) != 1 || sandboxes[0] != sbx {
		t.Fatalf("sandboxes %v", sandboxes)
	}
	if len(devices) != 2 || devices[0] != mac || devices[1] != far {
		t.Fatalf("devices %v", devices)
	}
}

// A sandbox is offered only where one can be ordered and the account has none, made or coming.
func TestDockWantsSandbox(t *testing.T) {
	if (&Store{}).dockWantsSandbox() {
		t.Fatal("offered with no cloud to order from")
	}
	s := &Store{Clouds: stubClouds{}, Machines: []Machine{{ID: "mac", Local: true}}}
	if !s.dockWantsSandbox() {
		t.Fatal("not offered to an account with no sandbox")
	}
	p, _ := s.sandboxes()
	coming := "sbx-new"
	p.orders = []sandboxOrder{{ID: "o-1", State: "starting", DeviceID: &coming}}
	if s.dockWantsSandbox() {
		t.Fatal("offered while one is on its way")
	}
	p.orders = nil
	s.Machines = append(s.Machines, Machine{ID: "sbx", sandboxDevice: true})
	if s.dockWantsSandbox() {
		t.Fatal("offered beside a sandbox the account has")
	}
}

// The Room panel draws the offer above the devices, and a sandbox's line above this
// device's, tagged recommended; the own devices stay listed (owner 12-20: no fallback).
func TestDockRecommendsTheSandboxFirst(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	s.Clouds = stubClouds{}
	s.adock.open = true
	r.settle()
	offer, ok := tt.Access("Start a cloud sandbox, recommended")
	if !ok || !tt.HasText("THIS DEVICE") {
		t.Fatalf("no offer (%v) or the own devices went: %q", ok, tt.Texts())
	}
	// This device's workspace row (its line has no name of its own to find it by).
	mine, ok := tt.Access("Workspace Docs Site on Studio Mac")
	if !ok || mine.Bounds.Y < offer.Bounds.Y {
		t.Fatalf("the offer does not stand above this device (%v)", ok)
	}
	// A press is ＋ Room with Cloud chosen; Back leaves it as it was.
	if err := tt.Click("Start a cloud sandbox, recommended"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if s.adock.room == nil || s.adock.room.where != "cloud" || s.teams.device == nil || s.deviceFormOf().selected != "cloud" {
		t.Fatalf("the press did not open ＋ Room on Cloud: %+v", s.adock.room)
	}
	s.closeRoom()
	r.settle()

	var far *Machine
	for i := range s.Machines {
		if !s.Machines[i].Local {
			far = &s.Machines[i]
		}
	}
	if far == nil {
		t.Skip("the demo fleet has no other machine")
	}
	far.sandboxDevice = true
	r.settle()
	if _, ok := tt.Access("Start a cloud sandbox, recommended"); ok {
		t.Fatal("still offering one beside the account's sandbox")
	}
	if !tt.HasText("RECOMMENDED") || !tt.HasText("THIS DEVICE") {
		t.Fatalf("sandbox not tagged, or the own devices went: %q", tt.Texts())
	}
	sbx, ok1 := tt.Access("Open " + far.nameOf())
	mine, ok2 := tt.Access("Workspace Docs Site on Studio Mac")
	if !ok1 || !ok2 || sbx.Bounds.Y > mine.Bounds.Y {
		t.Fatalf("the sandbox's line is not above this device (%v, %v)", ok1, ok2)
	}
}

// SHARED WITH YOU (L440): the Room panel lists the open rooms others shared with this account
// under its machines, and a press opens the member's view of the room.
func TestDockListsRoomsSharedWithYou(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	s.p7Devices.rows = []source.RoomRow{
		{DeviceID: "sbx-own", Owner: "drej", Workspace: "mine", State: "open", Role: "owner"},
		{DeviceID: "sbx-9", RoomID: "room-9", Owner: "anvztor", Workspace: "anvztor's workspace", State: "open", Role: "member"},
		{DeviceID: "sbx-8", Owner: "mira", Workspace: "gone", State: "ended", Role: "member"},
	}
	s.adock.open = true
	r.settle()
	if !tt.HasText("SHARED WITH YOU") || !tt.HasText("anvztor's workspace") || tt.HasText("gone") {
		t.Fatalf("the panel's Shared with you: %q", tt.Texts())
	}
	if _, ok := tt.Access("Open @mira’s room"); ok {
		t.Fatal("an ended room is offered")
	}
	if err := tt.Click("Open @anvztor’s room"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if s.adock.open || s.p7MemberPlace() == nil || s.p7MemberPlace().DeviceID != "sbx-9" {
		t.Fatalf("the press did not open the member's room: open %v, place %+v", s.adock.open, s.p7MemberPlace())
	}

	// On the console the store's OpenRoom opens it instead.
	var opened string
	s.p7MemberPlaceClose()
	s.OpenRoom = func(room source.RoomRow) { opened = room.DeviceID }
	s.adock.open = true
	r.settle()
	if err := tt.Click("Open @anvztor’s room"); err != nil {
		t.Fatal(err)
	}
	if opened != "sbx-9" || s.p7MemberPlace() != nil {
		t.Fatalf("the console's OpenRoom was not asked: %q", opened)
	}
}
