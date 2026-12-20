package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The room sheet's changes (room-chat/RoomShareSheet.tsx): every one asks, keeps
// the answer's words, and reads the room again; a refused one says why in the
// sheet's own line and changes nothing.

// p7RoomNow is the clock the sheet's "expires in …" reads (the test pins it).
func (s *Store) p7RoomNow() float64 {
	if s.p7RoomClock != nil {
		return s.p7RoomClock()
	}
	return nowMs()
}

// p7RoomReload reads the held room again now (the sheet's load()).
func (s *Store) p7RoomReload(deviceID string) {
	key := roomKeyOf(deviceID)
	if e := s.p7Room.entries[key]; e != nil {
		go func() {
			a := s.p7RoomRead(s.ctx, deviceID, 0)
			if s.ctx == nil || s.update == nil {
				return
			}
			s.update(func() { s.p7RoomApply(key, a) })
		}()
	}
}

// p7RoomPut is put(): the whole member list, then the room read again.
func (s *Store) p7RoomPut(names []string, done func() string) {
	rs := &s.p7RoomUI
	chat, ok := s.roomChat()
	if !ok || rs.Busy {
		return
	}
	rs.Busy, rs.Said = true, nil
	device, ctx := rs.DeviceID, s.ctx
	// The RoomChat interface's share takes the device; the cache is read again after.
	go func() {
		a, err := chat.ChatShare(ctx, device, names)
		s.update(func() {
			rs.Busy = false
			switch {
			case err != nil:
				rs.Said = &p7Said{Text: p7RoomCopy.Offline, Bad: true}
			case !a.OK:
				rs.Said = &p7Said{Text: p7ChatErrorSentence(a.Error, p7RoomOwner(s)), Bad: true}
			default:
				rs.Typed = ""
				rs.Said = &p7Said{Text: done()}
				s.p7RoomReload(device)
			}
		})
	}()
}

// p7RoomLeave is leave(): the member's way out; the sheet closes with the view.
func (s *Store) p7RoomLeave(key, deviceID string) {
	rs := &s.p7RoomUI
	chat, ok := s.roomChat()
	if !ok || rs.Busy {
		return
	}
	rs.Busy, rs.Said = true, nil
	ctx := s.ctx
	go func() {
		a, err := chat.ChatLeave(ctx, deviceID)
		s.update(func() {
			rs.Busy = false
			if err == nil && a.OK {
				s.p7MemberPlaceClose()
				s.p7RoomSheetClose()
				return
			}
			if err != nil {
				rs.Said = &p7Said{Text: p7RoomCopy.Offline, Bad: true}
				return
			}
			rs.Said = &p7Said{Text: p7ChatErrorSentence(a.Error, p7RoomOwner(s)), Bad: true}
		})
	}()
}

// p7RoomNewLink is newLink(): the link on screen is revoked before a new one is minted.
func (s *Store) p7RoomNewLink(room source.ChatRoomNow) {
	rs := &s.p7RoomUI
	chat, ok := s.roomInvites()
	if !ok || rs.LinkBusy || room.RoomID == nil {
		return
	}
	rs.LinkBusy = true
	roomID, ctx := *room.RoomID, s.ctx
	old := rs.Link
	go func() {
		if old != nil {
			chat.RoomInvitesRevoke(ctx, roomID, old.Token)
		}
		a, err := chat.RoomInvitesNew(ctx, roomID)
		s.update(func() {
			rs.LinkBusy = false
			if err != nil || !a.OK {
				rs.Said = &p7Said{Text: "The link could not be made. Try again.", Bad: true}
				return
			}
			link := a.Value
			rs.Link = &link
			s.p7RoomKeepLink(rs.DeviceID, &link)
			rs.Said = nil
		})
	}()
}

// p7RoomRevokeLink is revokeLink().
func (s *Store) p7RoomRevokeLink(room source.ChatRoomNow) {
	rs := &s.p7RoomUI
	chat, ok := s.roomInvites()
	if !ok || rs.LinkBusy || rs.Link == nil || room.RoomID == nil {
		return
	}
	rs.LinkBusy = true
	roomID, token, ctx := *room.RoomID, rs.Link.Token, s.ctx
	go func() {
		a, err := chat.RoomInvitesRevoke(ctx, roomID, token)
		s.update(func() {
			rs.LinkBusy = false
			if err == nil && a.OK {
				rs.Link = nil
				s.p7RoomKeepLink(rs.DeviceID, nil)
				return
			}
			rs.Said = &p7Said{Text: "The link could not be revoked. Try again.", Bad: true}
		})
	}()
}

// p7RoomSetCollab is change(on): on names the warning's version as its ack.
func (s *Store) p7RoomSetCollab(c any, on bool) {
	rs := &s.p7RoomUI
	chat, ok := s.roomChat()
	if !ok || rs.Busy {
		return
	}
	rs.Busy, rs.Said = true, nil
	device, ctx := rs.DeviceID, s.ctx
	ack := ""
	if on {
		ack = p7RoomCollabAck
	}
	go func() {
		a, err := chat.ChatCollab(ctx, device, &on, ack)
		s.update(func() {
			rs.Busy = false
			switch {
			case err != nil:
				rs.Said = &p7Said{Text: p7RoomCopy.Offline, Bad: true}
			case !a.OK:
				rs.Said = &p7Said{Text: p7ChatErrorSentence(a.Error, ""), Bad: true}
			default:
				rs.Collab = &a.Value
				rs.Understood = false
			}
		})
	}()
}

// p7RoomGrant is toggle(): one member's use of one browser.
func (s *Store) p7RoomGrant(cardID, username string, on bool) {
	rs := &s.p7RoomUI
	chat, ok := s.roomChat()
	if !ok || rs.GrantBusy != "" {
		return
	}
	rs.GrantBusy, rs.Said = cardID+" "+username, nil
	device, ctx := rs.DeviceID, s.ctx
	go func() {
		a, err := chat.ChatCardGrant(ctx, device, cardID, username, on)
		s.update(func() {
			rs.GrantBusy = ""
			switch {
			case err != nil:
				rs.Said = &p7Said{Text: p7RoomCopy.Offline, Bad: true}
			case !a.OK:
				rs.Said = &p7Said{Text: p7ChatErrorSentence(a.Error, ""), Bad: true}
			default:
				for i := range rs.Cards {
					if rs.Cards[i].ID == cardID {
						rs.Cards[i].Grantees = a.Value.Grantees
					}
				}
			}
		})
	}()
}

// p7RoomCopied is how long COPIED stands in for COPY LINK (InviteLinkRow.tsx · COPIED_MS).
const p7RoomCopiedMS = 1500

// p7RoomCopyLink is onCopy: the link whole, and the row says COPIED for a moment.
// The window's own clipboard (native and web alike) takes it, on the press.
func (s *Store) p7RoomCopyLink(c *ui.Context) {
	rs := &s.p7RoomUI
	if rs.Link == nil {
		return
	}
	c.WriteClipboardThen(rs.Link.URL, func(err error) {
		if err != nil {
			rs.Said = &p7Said{Text: p7RoomCopyLinkFailed, Bad: true}
			return
		}
		if rs.Said != nil && rs.Said.Text == p7RoomCopyLinkFailed {
			rs.Said = nil
		}
		s.p7RoomCopied, s.p7RoomCopiedAt = true, s.p7RoomNow()
	})
}

// p7RoomCopied is COPIED standing in for COPY LINK, on the sheet's own clock.
func (s *Store) p7RoomCopiedNow() bool {
	return s.p7RoomCopied && s.p7RoomNow()-s.p7RoomCopiedAt < p7RoomCopiedMS
}
