package console

import (
	"regexp"
	"strings"
)

// The invite link's token (console/console-invite-token.ts, shared/room-invites.ts):
// <console>/invite#<token>, or /invite/<token>. It admits anyone holding it,
// so it is read from the fragment (or that one segment), kept for this tab
// only (sessionStorage, as Pending), taken off the address at boot, never
// logged, and let go once the link has said what it is.

// InviteTokenKey is console-invite-token.ts · INVITE_TOKEN_KEY.
const InviteTokenKey = "cr_console_invite"

// roomInviteToken is room-invites.ts · ROOM_INVITE_TOKEN (copied from the TS source).
var roomInviteToken = regexp.MustCompile(`^[A-Za-z0-9_-]{32,64}$`)

// IsRoomInviteToken is room-invites.ts · isRoomInviteToken.
func IsRoomInviteToken(s string) bool { return roomInviteToken.MatchString(s) }

// RoomInviteTokenOf is room-invites.ts · roomInviteTokenOf: the token in a link
// or a fragment, "" when there is none.
func RoomInviteTokenOf(link string) string {
	fragment := link
	if at := strings.IndexByte(link, '#'); at >= 0 {
		fragment = link[at+1:]
	}
	if IsRoomInviteToken(fragment) {
		return fragment
	}
	return ""
}

// InviteTokenOf is console-invite-token.ts · inviteTokenOf: the token an invite
// address carries — its fragment, else /invite/<token> — or "".
func InviteTokenOf(pathname, hash string) string {
	var parts []string
	for _, p := range strings.Split(pathname, "/") {
		if p != "" {
			parts = append(parts, p)
		}
	}
	if len(parts) == 0 || parts[0] != "invite" || len(parts) > 2 {
		return ""
	}
	if hash != "" {
		return RoomInviteTokenOf(hash)
	}
	if len(parts) == 2 && IsRoomInviteToken(parts[1]) {
		return parts[1]
	}
	return ""
}

// TakeInviteToken is console-invite-token.ts · takeInviteToken: a fresh address
// replaces any invite this tab held; bare /invite resumes an auth round trip.
func TakeInviteToken(pathname, hash, search string, pending KV) string {
	if pathname == "/invite" && hash == "" && search == "" {
		return HeldInviteToken(pending)
	}
	token := InviteTokenOf(pathname, hash)
	ForgetInviteToken(pending)
	if token != "" {
		_ = pending.Set(InviteTokenKey, token)
	}
	return token
}

// HeldInviteToken is the token this tab holds, or "".
func HeldInviteToken(pending KV) string {
	if held, ok := pending.Get(InviteTokenKey); ok && IsRoomInviteToken(held) {
		return held
	}
	return ""
}

// ForgetInviteToken lets the tab's token go.
func ForgetInviteToken(pending KV) { pending.Remove(InviteTokenKey) }

// InviteHold is console-invite-token.ts · InviteTokenHold: what the Join page
// reads its token from, made once by the wiring.
type InviteHold struct {
	pending KV
	token   string
}

// NewInviteHold is inviteTokenHold.
func NewInviteHold(pending KV, initial string) *InviteHold {
	return &InviteHold{pending: pending, token: initial}
}

// Token is the hold's token, or "".
func (h *InviteHold) Token() string {
	if h == nil {
		return ""
	}
	return h.token
}

// Forget lets it go, here and in the tab.
func (h *InviteHold) Forget() {
	if h == nil {
		return
	}
	h.token = ""
	if h.pending != nil {
		ForgetInviteToken(h.pending)
	}
}
