package app

import (
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// SHARE THIS ROOM (room-chat/RoomShareSheet.tsx, docs/room-ux/panel-share.html),
// in the ink skin's sheet dressing: a 420 card, 12 inside, 8 between, scrolled
// when it outgrows the window.
//
//	owner   People with INVITE, the invite link's row, the members with REMOVE,
//	        what members can and cannot do, the collaboration switch, who may use
//	        each browser
//	member  the same members, nothing to change, and Leave
//
// Every change is the whole member list (PUT members). The reads and changes are
// app/p7_room_store.go's; this is what it draws. Measured against ref/p7-room-*.png.

// p7Said is the sheet's one answer line: what it says, and whether it is a refusal.
type p7Said struct {
	Text string
	Bad  bool
}

// p7RoomUI is the sheet as this window holds it.
type p7RoomUI struct {
	Open     bool
	DeviceID string
	Typed    string
	// Link is the minted invite, kept here while the sheet is open (the only time its token is said).
	Link     *source.RoomInvite
	LinkBusy bool
	Busy     bool
	Said     *p7Said
	// Collab is the owner's switch, once read; Cards are the room's browsers, once read.
	Collab     *source.CollabNow
	Cards      []source.MemberCard
	CardsKnown bool
	Understood bool
	GrantBusy  string
}

// p7RoomSheetOpen opens the sheet on a device's room and reads what the owner's side needs.
func (s *Store) p7RoomSheetOpen(deviceID string) {
	s.p7RoomUI = p7RoomUI{Open: true, DeviceID: deviceID}
	chat, ok := s.src.(source.RoomChat)
	if !ok || s.ctx == nil || s.update == nil {
		return
	}
	ctx := s.ctx
	go func() {
		a, err := chat.ChatCollab(ctx, deviceID, nil, "")
		if err != nil || ctx.Err() != nil || !a.OK {
			return
		}
		s.update(func() { s.p7RoomUI.Collab = &a.Value })
	}()
	go func() {
		a, err := chat.ChatCards(ctx, deviceID)
		if err != nil || ctx.Err() != nil || !a.OK {
			return
		}
		s.update(func() {
			var browsers []source.MemberCard
			for _, one := range a.Value.Cards {
				if one.Kind == "browser" {
					browsers = append(browsers, one)
				}
			}
			s.p7RoomUI.Cards, s.p7RoomUI.CardsKnown = browsers, true
		})
	}()
}

func (s *Store) p7RoomSheetClose() {
	s.p7RoomUI = p7RoomUI{}
	// The visit's share is forgotten here, not through p4GuestShareDone: that one
	// closes this sheet, and closing would close forever (a stack overflow in the
	// merged tree, 0.7.0).
	s.p4Guest.sharing = nil
	s.p7RoomsAgain()
	if s.p7RoomAgain != nil {
		s.p7RoomAgain()
	}
}

// p7RoomSheetView draws the sheet over everything (the window's modal).
func (s *Store) p7RoomSheetView(c *ui.Context, w, h float32, k Ink) {
	rs := &s.p7RoomUI
	key := roomKeyOf(rs.DeviceID)
	st := s.roomLook(key, rs.DeviceID)
	owner := source.ChatRoomNow{}
	if st.Kind == "ready" {
		owner = st.Room
	}
	isOwner := owner.Role == "owner"
	closeIt := func() { s.p7RoomSheetClose() }

	title := "In this room"
	if isOwner {
		title = "Share this room"
	}
	var veilTop float32
	if s.p4GuestSheetOwner() != "" {
		// MachineGuestView keeps the host's route bar above its backdrop.
		veilTop = s.headH()
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(113).Children(func() {
		// workspace-wall.css · .cr-wsw-sheet
		ui.Box(c).Absolute().Left(0).Top(veilTop).Size(w, h-veilTop).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(closeIt)
		sheetW := min(float32(420), w-32)
		const pad, gap = float32(12), float32(8)
		inner := sheetW - 2*pad - 2
		maxH := h - 32
		// The sheet is as tall as its content, up to the window: what does not fit scrolls.
		// The window's padding 16, the sheet centred in it while it is shorter than the window (place-items:center).
		ui.Column(c).Absolute().Left((w - sheetW) / 2).Top(16).Width(sheetW).Height(maxH).Justify(ui.Center).Children(func() {
			ui.Column(c).Width(sheetW).MaxHeight(maxH).Padding(pad).Gap(gap).
				Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).
				Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))).
				OnClick(func() {}).Role(ui.RoleDialog).Label(title).Children(func() {
				ui.Scroll(c).Width(inner).MaxHeight(maxH - 2*pad - 2).Vertical().Scrollbars(false).TrackScroll(&s.p7RoomScroll).Children(func() {
					ui.Column(c).Width(inner).Gap(gap).Children(func() {
						p3WsHead(c, k, Caps(title), inner)
						if st.Kind == "loading" {
							p7RoomSay(c, k, "Reading the room…", "quiet", inner)
							return
						}
						if st.Kind != "ready" {
							p7RoomSay(c, k, p7ChatErrorSentence(st.Error, ""), "refused", inner)
							return
						}
						p7RoomSay(c, k, owner.Workspace, "quiet", inner)
						members := p7OtherMembers(owner)
						if isOwner && owner.State != "ended" {
							s.p7RoomPeople(c, k, inner, members)
							s.p7InviteLink(c, k, inner, owner)
						}
						s.p7RoomMembersList(c, k, owner, members, isOwner, inner)
						if isOwner {
							if owner.Collab {
								p7RoomSay(c, k, p7RoomCopy.CollabOn, "", inner)
							} else {
								p7RoomSay(c, k, p7RoomCopy.CanDo+" "+p7RoomCopy.CannotDo, "quiet", inner)
							}
							if owner.State != "ended" {
								s.p7RoomCollab(c, k, inner)
								if len(members) > 0 {
									s.p7RoomGrants(c, k, inner, members)
								}
							}
						}
						if owner.State == "ended" {
							p7RoomSay(c, k, p7RoomCopy.Ended, "refused", inner)
						}
						if rs.Said != nil && !(p7RoomCopyFailed(rs.Said) && rs.Link != nil) {
							tone := ""
							if rs.Said.Bad {
								tone = "refused"
							}
							p7RoomSay(c, k, rs.Said.Text, tone, inner)
						}
						// The foot: a member may leave; anyone closes.
						// .cr-ws-new-foot is a grid of auto 1fr: Leave, then Close, each in its own column from the left.
						ui.Row(c).Width(inner).Gap(6).Margin(1, 0, 0, 0).Label("foot").Children(func() { // Chrome's foot sits 1.2 lower: the sheet ends where its own does
							if !isOwner {
								p3WsButton(c, k, "Leave", rs.Busy, func() { s.p7RoomLeave(key, rs.DeviceID) })
							}
							p3WsButton(c, k, "Close", false, closeIt)
						})
					})
				})
			})
		})
	})
}

// p7OtherMembers is the sheet's members (the owner left out), as usernames.
func p7OtherMembers(room source.ChatRoomNow) []string {
	out := []string{}
	for _, m := range room.Members {
		if m.Username != room.Owner {
			out = append(out, m.Username)
		}
	}
	return out
}

// p7RoomPeople is People: the field (@mira @carol) and INVITE.
func (s *Store) p7RoomPeople(c *ui.Context, k Ink, inner float32, members []string) {
	rs := &s.p7RoomUI
	p7RoomSay(c, k, "People", "quiet", inner)
	ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Center).Children(func() {
		p3WsInput(c, k, "room-people", "@mira @carol", &rs.Typed).Grow(1)
		empty := p7TypedMembers(rs.Typed)
		p3WsButton(c, k, "INVITE", rs.Busy || len(empty) == 0, func() {
			names := []string{}
			for _, one := range p7TypedMembers(rs.Typed) {
				if one != "" && one != p7RoomOwner(s) && !contains(members, one) {
					names = append(names, one)
				}
			}
			if len(names) == 0 {
				return
			}
			s.p7RoomPut(append(append([]string{}, members...), names...), func() string {
				out := ""
				for _, one := range names {
					out += "@" + one + " "
				}
				return "Invited " + strings.TrimSpace(out) + "."
			})
		})
	})
}

func p7RoomOwner(s *Store) string {
	if st := s.roomLook(roomKeyOf(s.p7RoomUI.DeviceID), s.p7RoomUI.DeviceID); st.Kind == "ready" {
		return st.Room.Owner
	}
	return ""
}

func contains(xs []string, x string) bool {
	for _, one := range xs {
		if one == x {
			return true
		}
	}
	return false
}

// p7RoomMembersList is In this room: the owner, then the members, each with REMOVE.
func (s *Store) p7RoomMembersList(c *ui.Context, k Ink, room source.ChatRoomNow, members []string, owner bool, inner float32) {
	p7RoomSay(c, k, "In this room", "quiet", inner)
	ui.Column(c).Width(inner).Gap(6).Children(func() {
		p7RoomMemberRow(c, k, room.Owner, room, true, false, func() {}, inner)
		for _, one := range members {
			name := one
			p7RoomMemberRow(c, k, name, room, false, owner && room.State != "ended", func() {
				// REMOVE: the whole list without this one.
				next := []string{}
				for _, m := range members {
					if m != name {
						next = append(next, m)
					}
				}
				s.p7RoomPut(next, func() string { return "@" + name + " can no longer reach this room." })
			}, inner)
		}
	})
}

// p7RoomMemberRow is one li: the initial avatar, @name, and the owner's mark or REMOVE.
func p7RoomMemberRow(c *ui.Context, k Ink, name string, room source.ChatRoomNow, isOwner, removable bool, remove func(), inner float32) {
	ui.Row(c).Width(inner).MinHeight(24).Gap(8).AlignItems(ui.Center).Children(func() {
		p7RoomAvatar(c, k, name, 24, isOwner, contains(room.Present, name))
		ui.Text(c, "@"+name).Font(Sans).FontSize(12).FontWeight(500).TextColor(k.Ink).NoWrap().Grow(1)
		if isOwner {
			ui.Text(c, "owner").Font(Mono).FontSize(10).TextColor(k.Muted).NoWrap()
			return
		}
		if removable {
			p3WsButton(c, k, "REMOVE", false, remove)
		}
	})
}

// p7RoomAvatar is .cr-acct-avatar.cr-room-ava: the initials on amber, a hair, and a dot when here now.
func p7RoomAvatar(c *ui.Context, k Ink, username string, size float32, owner, present bool) {
	title := "@" + username
	if owner {
		title += " (owner)"
	}
	if present {
		title += " · here now"
	}
	ui.Box(c).Size(size, size).Radius(k.R(size/2)).Background(k.Gold).Border(2, k.Rule).AlignItems(ui.Center).Justify(ui.Center).
		Label(title).Children(func() {
		ui.Text(c, p7InitialsOf(username)).Font(Mono).FontSize(size*8.5/24).TextColor(k.OnGold).NoWrap().LineHeight(1).Margin(-1, 0, 0, 0) // 1px up, as the sheet's body text
		// .cr-room-ava.present::after: a 7px dot at the coin's lower right, 2 out, ringed in cream.
		if present {
			ui.Box(c).Absolute().Right(-2).Bottom(-2).Size(9, 9).Radius(k.R(4.5)).Background(ui.Hex("#2e7d32")).Border(1, k.Card)
		}
	})
}

// p7InviteLink is room-invite/InviteLinkRow.tsx: no link mints one; a live link
// is a read-only field with COPY LINK, how long it has, NEW LINK and REVOKE.
func (s *Store) p7InviteLink(c *ui.Context, k Ink, inner float32, room source.ChatRoomNow) {
	rs := &s.p7RoomUI
	ui.Column(c).Width(inner).Gap(6).Children(func() {
		ui.Text(c, "Invite link").Font(Sans).FontSize(12).TextColor(k.Muted).NoWrap()
		if rs.Link == nil {
			ui.Row(c).Width(inner).AlignItems(ui.Center).Children(func() {
				p3WsButton(c, k, "CREATE A LINK", rs.LinkBusy, func() { s.p7RoomNewLink(room) })
			})
			return
		}
		line, live := p7TimeUntil(rs.Link.ExpiresAt, s.p7RoomNow())
		said := "This link has expired."
		if live {
			said = "expires in " + line
		}
		if live {
			copyLabel := "COPY LINK"
			if s.p7RoomCopiedNow() {
				copyLabel = "COPIED"
				// COPY LINK comes back once COPIED has stood its moment.
				c.After(time.Duration(p7RoomCopiedMS-(s.p7RoomNow()-s.p7RoomCopiedAt)+16) * time.Millisecond)
			}
			ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Center).Children(func() {
				imeTextInputBase(c.Key("room-link"), &rs.Link.URL).ReadOnly(true).Height(30).Padding(0, 8).Font(Mono).FontSize(12).
					TextColor(k.Ink).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(3)).Grow(1).MinWidth(0).Label("Invite link")
				p7RoomPick(c, k, copyLabel, rs.LinkBusy, func() { s.p7RoomCopyLink(c) })
			})
			// A failed copy says so under the link, once, wrapped to the sheet (not in the bottom line too).
			if p7RoomCopyFailed(rs.Said) {
				p7RoomSay(c, k, rs.Said.Text, "refused", inner)
			}
		}
		ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Grow(1).MinWidth(0).Clip().Children(func() {
				p1BodyLift(ui.Text(c, said).Font(Sans).FontSize(12).FixedLineHeight(p7BodyLine).TextColor(k.InkSoft).Opacity(.7).NoWrap(), 12, p7BodyLine)
			})
			p3WsButton(c, k, "NEW LINK", rs.LinkBusy, func() { s.p7RoomNewLink(room) })
			if live {
				p3WsButton(c, k, "REVOKE", rs.LinkBusy, func() { s.p7RoomRevokeLink(room) })
			}
		})
	})
}

// p7RoomCollab is room-chat/RoomCollabPanel.tsx, the owner's switch: on, what
// turning it off cannot do; off, every risk, then a box that must be ticked.
func (s *Store) p7RoomCollab(c *ui.Context, k Ink, inner float32) {
	rs := &s.p7RoomUI
	ui.Column(c).Width(inner).Gap(6).Margin(8, 0, 0, 0).Children(func() {
		ui.Box(c).Width(inner).Height(1).Background(k.Hair2).Margin(0, 0, 2, 0) // the 6 gap makes the CSS padding 8
		p7RoomSay(c, k, p7RoomCopy.CollabTitle, "quiet", inner)
		now := rs.Collab
		if now == nil {
			p7RoomSay(c, k, "Reading…", "quiet", inner)
			return
		}
		if now.On {
			p7RoomSay(c, k, p7RoomCopy.CollabOn, "", inner)
			p7RoomSay(c, k, p7RoomCopy.CollabRevoke, "refused", inner)
			ui.Row(c).Width(inner).Children(func() {
				p3WsButton(c, k, "TURN OFF", rs.Busy, func() { s.p7RoomSetCollab(c, false) }).Width(inner)
			})
			return
		}
		p7RoomSay(c, k, p7RoomCopy.CollabOff, "", inner)
		// The warning's lines: 12 over 18, a bullet 18 in from the edge.
		ui.Column(c).Width(inner).Children(func() {
			for _, line := range p7RoomCopy.CollabWarning {
				ui.Row(c).Width(inner).AlignItems(ui.Start).Children(func() {
					ui.Box(c).Width(18).Height(18).Children(func() {
						// The list marker is a disc in the 18px CSS indent.
						ui.Box(c).Absolute().Left(3).Top(7).Size(4, 4).Radius(k.R(2)).Background(k.Ink)
					})
					p7SayAt(c, k, line, k.Ink, inner-18, 18)
				})
			}
		})
		hosted := now.Hosted == "verified"
		if !hosted {
			p7RoomSay(c, k, p7RoomCopy.CollabNotHosted, "refused", inner)
		}
		// The checkbox label uses the browser's normal 15px line box. Its
		// first baseline sits a row above the preceding fixed-line paragraphs.
		ui.Row(c).Width(inner).Gap(8).Margin(-1, 0, 0, 0).AlignItems(ui.Start).Children(func() {
			tapFeel(ui.Box(c).Size(13, 13).Margin(3, 3, 0, 4).Border(1, k.Rule).Radius(k.R(3)).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).
				Disabled(!hosted).OnClick(func() {
				if hosted {
					rs.Understood = !rs.Understood
				}
			}), k.Ink, k.R(3)).Children(func() {
				if rs.Understood {
					ui.Text(c, "✓").Font(Sans).FontSize(10).TextColor(k.Gold)
				}
			})
			p7SayAt(c, k, p7RoomCopy.CollabConfirm, k.Ink, inner-28, 15) // 12 over 15, its own lines (input 4+13+3, gap 8)
		})
		ui.Row(c).Width(inner).Children(func() {
			// Disabled in the sheet's meaning, not its fade: Chrome draws .cr-ws-cancel:disabled undimmed.
			// A flex column stretches its buttons: the sheet's own are the panel's width.
			p3WsButton(c, k, "TURN ON COLLABORATION", false, func() {
				if hosted && rs.Understood && !rs.Busy {
					s.p7RoomSetCollab(c, true)
				}
			}).Width(inner)
		})
	})
}

// p7RoomGrants is room-chat/RoomBrowserGrants.tsx: every browser as a card, one
// press per member to let them use it and one more to stop.
func (s *Store) p7RoomGrants(c *ui.Context, k Ink, inner float32, members []string) {
	rs := &s.p7RoomUI
	ui.Column(c).Width(inner).Gap(8).Children(func() {
		p7RoomSay(c, k, p7RoomCopy.GrantsTitle, "quiet", inner)
		if !rs.CardsKnown && rs.Said == nil {
			p7RoomSay(c, k, "Reading…", "quiet", inner)
			return
		}
		if rs.CardsKnown && len(rs.Cards) == 0 {
			p7RoomSay(c, k, p7RoomCopy.GrantsNone, "quiet", inner)
			return
		}
		for _, card := range rs.Cards {
			card := card
			ui.Column(c).Width(inner).Gap(4).Padding(8).Border(1, k.Hair2).Radius(k.R(6)).Children(func() {
				ui.Text(c, card.Name).Font(Sans).FontSize(16).FontWeight(700).TextColor(k.Ink).NoWrap()
				sub := card.Title
				if sub == "" {
					sub = card.URL
				}
				ui.Text(c, sub).Font(Mono).FontSize(11).FixedLineHeight(14.3).TextColor(k.Muted).NoWrap() // 11 over 14.3
				ui.Row(c).Width(inner - 18).Gap(6).Wrap().Children(func() {
					for _, m := range members {
						on := contains(card.Grantees, m)
						name := m
						label := "@" + name + " · view only"
						if on {
							label = "@" + name + " · can use"
						}
						p7RoomWho(c, k, label, on, rs.GrantBusy != "", func() { s.p7RoomGrant(card.ID, name, !on) })
					}
				})
			})
		}
	})
}

// p7Say is .cr-ws-say in a colour of its own: 12 over 16.8 (the lines' own
// height, pinned: MyGo's LineHeight multiplies the font's line, not its size).
func p7Say(c *ui.Context, k Ink, text string, col ui.Color, inner float32) {
	p7SayAt(c, k, text, col, inner, p7BodyLine)
}

func p7SayAt(c *ui.Context, k Ink, text string, col ui.Color, inner, line float32) {
	p1BodyLift(ui.Text(c, text).Font(Sans).FontSize(12).FixedLineHeight(line).TextColor(col).Width(inner), 12, line)
}

// p7RoomSay is p3WsSay with its line pinned: quiet is ink-soft at 0.7, refused the danger rose.
func p7RoomSay(c *ui.Context, k Ink, text, tone string, inner float32) {
	col, alpha := k.Ink, float32(1)
	switch tone {
	case "quiet":
		col, alpha = k.InkSoft, .7
	case "refused":
		col = ui.Hex("#b3261e")
	}
	p1BodyLift(ui.Text(c, text).Font(Sans).FontSize(12).FixedLineHeight(p7BodyLine).TextColor(col).Opacity(alpha).Width(inner), 12, p7BodyLine)
}

// p7RoomWho is a grant's press: .cr-ws-cancel, and when it is on, the border in
// currentColor and the words at 600 (.cr-room-grant-who .on).
func p7RoomWho(c *ui.Context, k Ink, label string, on, disabled bool, click func()) {
	b := tapFeel(ui.Box(c).Height(26).Padding(0, 10).AlignItems(ui.Center).Justify(ui.Center).Border(1, k.Hair2).Radius(k.R(3)).
		Label(label).Disabled(disabled).DimDisabled(false).OnClick(click), k.Ink, k.R(3))
	if on {
		b.BorderColor(k.Muted)
	}
	weight := 400
	if on {
		weight = 600
	}
	b.Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(9).LetterSpacing(.72).FontWeight(weight).TextColor(k.Muted).NoWrap()
	})
}

// p7RoomCopyLinkFailed is InviteLinkRow's line when no clipboard took the link.
const p7RoomCopyLinkFailed = "The link could not be copied. Select it and copy it by hand."

// p7RoomCopyFailed is whether the sheet's line is a failed COPY LINK, which the link's row says itself.
func p7RoomCopyFailed(said *p7Said) bool {
	return said != nil && said.Text == p7RoomCopyLinkFailed
}

// p7RoomPick is .cr-ws-dir-pick: the sheet's own pick button — mono 11 in ink on
// cream, a 1.5 soft line, rounded 3, 6/8 in — not the pixel caps of .cr-ws-cancel.
func p7RoomPick(c *ui.Context, k Ink, label string, busy bool, click func()) {
	b := tapFeel(ui.Box(c).Height(30).Padding(0, 8).Radius(k.R(3)).Background(k.Paper).Border(1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
		Label(label).Disabled(busy).DimDisabled(false).OnClick(click), k.Ink, k.R(3))
	if busy {
		b.Opacity(.5)
	}
	b.Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(11).LineHeight(1).TextColor(k.Ink).NoWrap()
	})
}

// p7BodyLine is .cr-ws-say's 12 over 1.4 (16.8) at the whole-pixel line MyGo
// keeps: it floors a fractional fixed line to the pixel row, so 16.8 becomes a
// 16 line, a pixel short of Chrome's and one short per line of flow. Its own line is the CSS one: P1's lift puts the ink on Chrome's row.
const p7BodyLine = 16.8
