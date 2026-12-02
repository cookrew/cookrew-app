package app

import (
	"context"
	"testing"
)

// TestP4GuestShare is MachineGuestView's share report: the guest's SHARE reaches
// the window, which marks that machine's sheet up; a page that is no guest has
// no window to ask; the sheet closes, and a visit over takes its sheet with it.
func TestP4GuestShare(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	updates := make(chan func(), 8)
	win := &Store{ctx: ctx, update: func(fn func()) { updates <- fn }}
	g := &p6Guest{id: "0b6f3f50-6a0e-4a8e-9a43-3b0c1d2e4f5a", name: "Sandbox"}
	win.p6.guest = g
	guest := &Store{}
	if guest.p4ShareToWindow() {
		t.Fatal("a page that is no guest offers the window's sheet")
	}
	win.p4WireGuest(g, guest)
	if !guest.p4ShareToWindow() {
		t.Fatal("a guest has no window to share in")
	}
	guest.p4ReportShare()
	(<-updates)()
	if got := win.p4GuestSharing(); got != g.id {
		t.Fatalf("sharing %q, want %q", got, g.id)
	}
	// The window's share sheet opens for that machine, over the guest.
	if !win.p7RoomUI.Open || win.p7RoomUI.DeviceID != g.id || win.p4GuestSheetOwner() != g.id {
		t.Fatalf("sheet %+v, owner %q", win.p7RoomUI, win.p4GuestSheetOwner())
	}
	win.p4GuestShareDone()
	if win.p4GuestSharing() != "" || win.p7RoomUI.Open {
		t.Fatal("the sheet stayed up after it closed")
	}
	guest.p4ReportShare()
	(<-updates)()
	win.p6.guest = nil // the visit is over
	if win.p4GuestSharing() != "" {
		t.Fatal("a sheet outlived its visit")
	}
	// A report that arrives after the visit is over opens nothing.
	guest.p4ReportShare()
	(<-updates)()
	if win.p4Guest.sharing != nil {
		t.Fatal("a late report opened a sheet")
	}
}
