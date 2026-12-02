package app

import (
	"context"
	"image"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p7RoomShot is a room's desktop: the fixture's window, and the room the sheet
// reads, answered by a fake (ref-p7-shots.mjs · roomApi, the same numbers).
type p7RoomDesk struct {
	*p7RoomFake
	s *Store
}

func p7RoomShot(t *testing.T) (*p7RoomDesk, *ui.Tester) {
	t.Helper()
	dev, rid, card := "box-2", "room-1", "scout-1"
	f := &p7RoomFake{
		room: source.ChatRoomNow{Role: "owner", RoomID: &rid, DeviceID: &dev, Owner: "drej", Workspace: "Ops", State: "open",
			Members: []source.ChatMember{{Username: "drej", Role: "owner"}, {Username: "mira", Role: "member"}, {Username: "carol", Role: "member"}},
			Present: []string{"mira"}, CardID: &card, AgentName: "Scout"},
		collab: source.CollabNow{Consent: false, Hosted: "not_hosted", On: false},
		cards: []source.MemberCard{
			{Kind: "browser", ID: "b1", Name: "Release notes", URL: "https://notes.example/release", Title: "Release notes 1.4", Creator: "drej", Operable: true, Grantees: []string{"mira"}},
			{Kind: "browser", ID: "b2", Name: "Docs", URL: "https://docs.example", Title: "", Creator: "drej", Operable: true},
			{Kind: "note", ID: "n1", Name: "checklist", Lines: 12, Author: stringPtr("drej")},
		},
	}
	base := p7Desk(t)
	s := &Store{Skin: base.Skin, src: f, Machines: base.Machines, Activity: base.Activity, Workspace: base.Workspace}
	// The sheet's clock: the reference mints its link a second before the shot.
	at := float64(1796000000000)
	s.p7RoomClock = func() float64 { return at }
	// The room, as a read would leave it: ready, read from the fake's data.
	s.p7Room.entries = map[string]*p7RoomEntry{roomKeyOf("box-2"): {state: p7RoomState{Kind: "ready", Room: f.room, Messages: []source.RoomMessage{}}, deviceID: "box-2"}}
	collab := f.collabNow() // its own copy: the fake writes its field on the sheet's goroutines
	s.p7RoomUI = p7RoomUI{Open: true, DeviceID: "box-2", Collab: &collab, CardsKnown: true}
	var browsers []source.MemberCard
	for _, c := range f.cards {
		if c.Kind == "browser" {
			browsers = append(browsers, c)
		}
	}
	s.p7RoomUI.Cards = browsers
	return &p7RoomDesk{p7RoomFake: f, s: s}, ui.NewTester(s.View, 1180, 760)
}

// The owner's sheet: People with INVITE, the invite link, the members, what they
// can and cannot do, the collaboration switch off on an unconfirmed sandbox.
func TestP7ParityRoomSheetOwner(t *testing.T) {
	RegisterFonts()
	d, tt := p7RoomShot(t)
	_ = d
	p7BarShot(t, "room-sheet-owner", tt, image.Rect(380, 16, 800, 744), false)
}

// The member's: the members, nothing to change, and Leave / Close.
func TestP7ParityRoomSheetMember(t *testing.T) {
	RegisterFonts()
	d, tt := p7RoomShot(t)
	d.s.p7Room.entries[roomKeyOf("box-2")].state.Room.Role = "member"
	p7BarShot(t, "room-sheet", tt, image.Rect(380, 272, 800, 488), false)
	writePNG(t, "../parity/out/p7-room-sheet-member.png", tt.Image())
}

// The collaboration switch, off, scrolled to, as the reference has it.
func TestP7ParityRoomCollab(t *testing.T) {
	RegisterFonts()
	d, tt := p7RoomShot(t)
	d.s.p7RoomScroll.Y = 289 // the reference's scrollIntoView: the panel's top 113 into the sheet (content at 29)
	// Logged, not held: the panel's words all land within 2px, but its confirm row (Chrome's
	// own 13px checkbox border, and a label that wraps at 15 over 15 where MyGo's text wants
	// 18) and the button under it are 6 lower here (PORTING.md · room-chat).
	p7BarShot(t, "room-collab", tt, image.Rect(393, 142, 787, 483), false)
}

// Who can use each browser, further down the same sheet.
func TestP7ParityRoomGrants(t *testing.T) {
	RegisterFonts()
	d, tt := p7RoomShot(t)
	d.s.p7RoomScroll.Y = 9999 // the sheet at its end, as the reference (clamped by its content)
	// Logged, not held: each card's title, address and presses land, and the card's 8 inside
	// are off by the browser's 8.5 line box on the 11px address (PORTING.md · room-chat).
	p7BarShot(t, "room-grants", tt, image.Rect(393, 491, 787, 696), false)
}

// The invite link's row before one is minted: its label and CREATE A LINK.
func TestP7ParityRoomInviteRow(t *testing.T) {
	RegisterFonts()
	d, tt := p7RoomShot(t)
	// The reference's link, minted a moment before its shot: 43 k's, 24 hours left on the sheet's clock.
	token := strings.Repeat("k", 43)
	d.s.p7RoomUI.Link = &source.RoomInvite{Token: token, URL: "https://console.cookrew.dev/invite#" + token, ExpiresAt: 1796000000000 + 24*3600*1000}
	p7BarShot(t, "room-invite-link", tt, image.Rect(393, 139, 787, 186), false)
}

// p7RoomFakeChat calls through the sheet: the fake answers, on the store's clock.
func TestP7RoomSheetChanges(t *testing.T) {
	RegisterFonts()
	d, tt := p7RoomShot(t)
	s := d.s
	updates := make(chan func(), 32)
	s.ctx = context.Background()
	s.update = func(fn func()) { updates <- fn }
	waitFor := func(what string, done func() bool) {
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
	tt.Frame()
	// REMOVE carol: the whole list without her reaches the fake.
	s.p7RoomPut([]string{"mira"}, func() string { return "carol gone" })
	// The sheet's own line, not the fake's record: the record lands before the update is pumped.
	waitFor("the share", func() bool { return s.p7RoomUI.Said != nil })
	got := d.sharedLists()[0]
	if len(got) != 1 || got[0] != "mira" {
		t.Fatalf("members sent: %v", got)
	}
	if s.p7RoomUI.Said == nil || s.p7RoomUI.Said.Text != "carol gone" {
		t.Fatalf("said: %+v", s.p7RoomUI.Said)
	}
	// A link: minted, and the row holds its token.
	room := s.p7Room.entries[roomKeyOf("box-2")].state.Room
	s.p7RoomNewLink(room)
	waitFor("the link", func() bool { return s.p7RoomUI.Link != nil })
	if s.p7RoomUI.Link == nil || s.p7RoomUI.Link.ExpiresAt == 0 {
		t.Fatalf("link: %+v", s.p7RoomUI.Link)
	}
	// A new link revokes the old first.
	old := s.p7RoomUI.Link.Token
	s.p7RoomNewLink(room)
	waitFor("the second link", func() bool { return s.p7RoomUI.Link != nil && s.p7RoomUI.Link.Token != old })
	revoked := d.revokedList()
	if len(revoked) != 1 || revoked[0] != old {
		t.Fatalf("revoked: %v", revoked)
	}
	// Collaboration on names the warning's version.
	s.p7RoomSetCollab(nil, true)
	waitFor("the switch", func() bool { return s.p7RoomUI.Collab.On })
	collabs := d.collabCalls()
	if len(collabs) != 1 || collabs[0] != "true room-collab/1" {
		t.Fatalf("collab: %v", collabs)
	}
	// A grant: one member, one browser.
	s.p7RoomGrant("b1", "carol", true)
	waitFor("the grant", func() bool {
		return s.p7RoomUI.GrantBusy == "" && len(s.p7RoomUI.Cards) > 0 && contains(s.p7RoomUI.Cards[0].Grantees, "carol")
	})
	grants := d.grantCalls()
	if len(grants) != 1 || grants[0] != "b1 carol true" {
		t.Fatalf("grants: %v", grants)
	}
	// Leaving closes the sheet and the place.
	s.p7MemberPlaceOpen(source.RoomRow{DeviceID: "box-2", Role: "member"})
	s.p7RoomLeave(roomKeyOf("box-2"), "box-2")
	waitFor("the leave", func() bool { return !s.p7RoomUI.Open })
	if s.p7MemberPlace() != nil {
		t.Fatal("the place stayed open")
	}
}

func stringPtr(s string) *string { return &s }
