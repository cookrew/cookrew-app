package app

import (
	"encoding/json"
	"math"
	"regexp"
	"sort"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The room's words and pure rules (shared/room-chat.ts, shared/room.ts ·
// parseRoomMessage/mentionsAgent, shared/rooms.ts · typedMembers,
// shared/room-invite-time.ts · timeUntil), checked against the TypeScript
// (p7_room_oracle_test.go, parity/oracle/p7-room.mjs). Shared by the owner's
// side (P7) and a member's (P6): call these, do not copy them.

// p7RoomCopy is ROOM_CHAT_COPY.
var p7RoomCopy = struct {
	Ended, Offline, NoRoom, Busy, BadText, Full, Failed, Hint, CanDo, CannotDo, Unchecked, MemberHint string
	CollabTitle, CollabOff, CollabOn, CollabConfirm, CollabNotHosted, CollabRevoke                    string
	BrowserYours, NotGranted, BadAddress, GrantsTitle, GrantsNone, InviteSoon                         string
	CollabWarning                                                                                     []string
	Removed, MemberLede, MemberLedeCollab, AgentOwnerOnly, BrowserViewOnly                            func(string) string
}{
	Ended:       "This sandbox has ended.",
	Offline:     "The sandbox is offline.",
	NoRoom:      "This sandbox has no room.",
	Busy:        "Too many messages. Wait a minute.",
	BadText:     "That message cannot be sent: it is empty or too long.",
	Full:        "This room is full (20).",
	Failed:      "That did not work. Try again.",
	Hint:        "Message the room…  @agent asks the agent",
	CanDo:       "They can: chat in the room, read and write its notes, and watch its browsers; use a browser you let them use.",
	CannotDo:    "They cannot ask the agent (only you do), see your terminal or LIVE, or reach your other machines or your account. They read what the agent answers you here, and it can read every file in this sandbox: ask it only what they may see.",
	Unchecked:   "The sandbox cannot check this room with cookrew.dev just now. Try again in a moment.",
	MemberHint:  "Message the room…",
	CollabTitle: "Room collaboration",
	CollabOff:   "Off: only you ask the agent; members chat.",
	CollabOn:    "On: every member can @agent on this card.",
	CollabWarning: []string{
		"Members can make the agent run any command this sandbox allows, read its files and any credentials on it, use the sessions it is signed in to, and spend its Cookrew Cloud credit.",
		"This card's history, and everything after, is shown to the room's members.",
		"Nothing here can stop what the agent reads from being repeated in the room or sent elsewhere.",
		"Turning it off stops new tasks only: it cannot undo code that ran or take back credentials it saw. If that matters, end the sandbox.",
	},
	CollabConfirm:   "I understand, and I want every member of this room to be able to use this agent.",
	CollabNotHosted: "Collaboration needs a Cookrew Cloud sandbox that cookrew.dev confirms as this room’s; this one is not, or cannot be checked just now.",
	CollabRevoke:    "Turning it off stops new tasks; it cannot undo code that ran or take back credentials it saw. If that matters, end the sandbox.",
	BrowserYours:    "You can use this browser.",
	NotGranted:      "You can watch this browser, not use it: its maker has not let you.",
	BadAddress:      "That address is outside this room: only plain web pages open here.",
	GrantsTitle:     "Who can use each browser",
	GrantsNone:      "No browser here is shown to members yet.",
	InviteSoon:      "Invite link: coming with the next update.",
	Removed:         func(owner string) string { return "@" + owner + " removed you from this room." },
	MemberLede: func(owner string) string {
		return "Shared with you by @" + owner + " — chat, read and write the notes, and watch the browsers here. @" + owner + " can let you use a browser; only @" + owner + " asks the agent."
	},
	MemberLedeCollab: func(owner string) string {
		return "Shared with you by @" + owner + " — collaboration is on: @agent works for everyone here, with @" + owner + "'s sandbox, its files and its signed-in sessions. Everything on this card is shared with the room."
	},
	AgentOwnerOnly:  func(owner string) string { return "Only @" + owner + " can ask the agent in this room." },
	BrowserViewOnly: func(creator string) string { return "View only: @" + creator + " can let you use it." },
}

// p7NoRoomYet is NO_ROOM_YET; p7RoomCollabAck is ROOM_COLLAB_ACK.
const (
	p7NoRoomYet     = "This sandbox has no room yet. Share a workspace into it (Share into sandbox… on a workspace) and its room opens here."
	p7RoomCollabAck = "room-collab/1"
	p7RoomTextMax   = 4000
)

// p7ChatErrorSentence is chatErrorSentence.
func p7ChatErrorSentence(err, owner string) string {
	c := p7RoomCopy
	switch err {
	case "room_ended":
		return c.Ended
	case "offline":
		return c.Offline
	case "removed":
		return c.Removed(owner)
	case "no_room":
		return c.NoRoom
	case "busy":
		return c.Busy
	case "bad_text":
		return c.BadText
	case "full":
		return c.Full
	case "agent_owner_only":
		return c.AgentOwnerOnly(owner)
	case "unchecked":
		return c.Unchecked
	case "not_granted":
		return c.NotGranted
	case "bad_address":
		return c.BadAddress
	}
	return c.Failed
}

func p7RoomRow(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	return m, ok
}

// p7ChatErrorOf is chatErrorOf: what a status from api/room means (0: nothing answered).
func p7ChatErrorOf(status int, body any) string {
	var said any
	if m, ok := p7RoomRow(body); ok {
		said = m["error"]
	}
	switch {
	case status == 0:
		return "offline"
	case said == "room_ended":
		return "room_ended"
	case said == "agent_owner_only":
		return "agent_owner_only"
	case said == "members_unknown" || said == "room_state_unknown":
		return "unchecked"
	case said == "guest_full":
		return "full"
	case said == "not_granted":
		return "not_granted"
	case said == "bad_address":
		return "bad_address"
	case said == "offline":
		return "offline"
	case status == 401 || status == 403 || said == "not_member":
		return "removed"
	case status == 404:
		return "no_room"
	case status == 429 || said == "rate_limited":
		return "busy"
	case status == 400 || status == 413:
		return "bad_text"
	case status == 502 || status == 503 || status == 504:
		return "offline"
	}
	return "failed"
}

// p7RoomName is room-chat.ts' name(): a string of 1..max UTF-16 units.
func p7RoomName(v any, max int) (string, bool) {
	s, ok := v.(string)
	if !ok || s == "" || jsLen(s) > max {
		return "", false
	}
	return s, true
}

var p7CardIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// p7ChatRoomOf is chatRoomOf: GET api/room as every build answers it; false for no room.
func p7ChatRoomOf(raw any, role string, roomID, deviceID *string) (source.ChatRoomNow, bool) {
	var out source.ChatRoomNow
	r, ok := p7RoomRow(raw)
	if !ok {
		return out, false
	}
	list, ok := r["members"].([]any)
	if !ok {
		return out, false
	}
	owner, ok := p7RoomName(r["owner"], 64)
	if !ok {
		return out, false
	}
	members := []source.ChatMember{}
	for i, one := range list {
		if i >= 64 {
			break
		}
		m, ok := p7RoomRow(one)
		if !ok {
			continue
		}
		u, ok := p7RoomName(m["username"], 64)
		if !ok {
			continue
		}
		role := "member"
		if m["role"] == "owner" {
			role = "owner"
		}
		members = append(members, source.ChatMember{Username: u, Role: role})
	}
	hasOwner := false
	for _, m := range members {
		if m.Username == owner {
			hasOwner = true
		}
	}
	if !hasOwner {
		members = append([]source.ChatMember{{Username: owner, Role: "owner"}}, members...)
	}
	present := []string{}
	if ps, ok := r["present"].([]any); ok {
		seen := map[string]bool{}
		for _, p := range ps {
			if s, ok := p7RoomName(p, 64); ok && !seen[s] {
				seen[s] = true
				present = append(present, s)
			}
		}
		if len(present) > 64 {
			present = present[:64]
		}
	}
	workspace, ok := p7RoomName(r["workspace"], 80)
	if !ok {
		if workspace, ok = p7RoomName(r["name"], 80); !ok {
			workspace = "room"
		}
	}
	state := "open"
	if r["state"] == "ended" {
		state = "ended"
	}
	var cardID *string
	if s, ok := r["cardId"].(string); ok && p7CardIDRe.MatchString(s) {
		cardID = &s
	}
	agentName := "agent"
	if a, ok := p7RoomRow(r["agent"]); ok {
		if n, ok := p7RoomName(a["name"], 80); ok {
			agentName = n
		}
	}
	collab := false
	if c, ok := p7RoomRow(r["collab"]); ok && c["on"] == true {
		collab = true
	}
	return source.ChatRoomNow{Role: role, RoomID: roomID, DeviceID: deviceID, Owner: owner, Workspace: workspace, State: state,
		Members: members, Present: present, CardID: cardID, AgentName: agentName, Collab: collab, WorkAgents: p7WorkAgentsOf(r["workAgents"])}, true
}

// p7WorkAgentsOf is the room's agents that take tasks ({id, name, status}), a bad row dropped; nil for none.
func p7WorkAgentsOf(raw any) []source.RoomWorkAgent {
	list, ok := raw.([]any)
	if !ok {
		return nil
	}
	var out []source.RoomWorkAgent
	for i, one := range list {
		if i >= 64 {
			break
		}
		m, ok := p7RoomRow(one)
		if !ok {
			continue
		}
		id, ok := p7RoomName(m["id"], 128)
		if !ok {
			continue
		}
		name, ok := p7RoomName(m["name"], 80)
		if !ok {
			name = id
		}
		status, _ := m["status"].(string)
		out = append(out, source.RoomWorkAgent{ID: id, Name: name, Status: status})
	}
	return out
}

// p7ParseRoomMessage is shared/room.ts · parseRoomMessage.
func p7ParseRoomMessage(raw any) (source.RoomMessage, bool) {
	var out source.RoomMessage
	r, ok := p7RoomRow(raw)
	if !ok {
		return out, false
	}
	a, ok := p7RoomRow(r["author"])
	if !ok {
		return out, false
	}
	id, ok := r["id"].(float64)
	if !ok || id != math.Trunc(id) || id < 1 || id > 9007199254740991 {
		return out, false
	}
	at, ok := r["at"].(float64)
	if !ok || math.IsInf(at, 0) || math.IsNaN(at) {
		return out, false
	}
	text, ok := r["text"].(string)
	if !ok || jsLen(text) > p7RoomTextMax {
		return out, false
	}
	user, ok := a["username"].(string)
	if !ok || user == "" || jsLen(user) > 64 {
		return out, false
	}
	role, _ := a["role"].(string)
	if role != "owner" && role != "guest" && role != "agent" {
		return out, false
	}
	out = source.RoomMessage{ID: int64(id), At: at, Author: source.RoomAuthor{Username: user, Role: role}, Text: text}
	p7RoomMessageExtras(r, &out)
	return out, true
}

// p7RoomMessageExtras reads what a task-aware room adds to a line: an idea's mark,
// the line it answers, and a task's snapshot (a malformed one is dropped, the line kept).
func p7RoomMessageExtras(r map[string]any, out *source.RoomMessage) {
	if r["thought"] == nil && r["replyTo"] == nil && r["task"] == nil {
		return
	}
	b, err := json.Marshal(map[string]any{"thought": r["thought"], "replyTo": r["replyTo"], "task": r["task"]})
	if err != nil {
		return
	}
	var extra struct {
		Thought any              `json:"thought"`
		ReplyTo any              `json:"replyTo"`
		Task    *source.RoomTask `json:"task"`
	}
	if json.Unmarshal(b, &extra) != nil {
		// Only the task can fail to decode: keep the other two.
		extra.Task = nil
		json.Unmarshal(b, &struct {
			Thought *any `json:"thought"`
			ReplyTo *any `json:"replyTo"`
		}{&extra.Thought, &extra.ReplyTo})
	}
	out.Thought = extra.Thought == true
	if n, ok := extra.ReplyTo.(float64); ok && n == math.Trunc(n) && n >= 1 && n <= 9007199254740991 {
		out.ReplyTo = int64(n)
	}
	if t := extra.Task; t != nil && roomTaskValid(t) {
		out.Task = t
	}
}

// p7ChatMessagesOf is chatMessagesOf: { messages: [...] }, a bad line dropped.
func p7ChatMessagesOf(body any) []source.RoomMessage {
	out := []source.RoomMessage{}
	r, ok := p7RoomRow(body)
	if !ok {
		return out
	}
	list, ok := r["messages"].([]any)
	if !ok {
		return out
	}
	for i, one := range list {
		if i >= 1000 {
			break
		}
		if m, ok := p7ParseRoomMessage(one); ok {
			out = append(out, m)
		}
	}
	return out
}

// p7SentMessageOf is sentMessageOf: the message a POST answered with.
func p7SentMessageOf(body any) (source.RoomMessage, bool) {
	r, ok := p7RoomRow(body)
	if !ok {
		return source.RoomMessage{}, false
	}
	return p7ParseRoomMessage(r["message"])
}

// p7CollabNowOf is collabNowOf: `on` is never more than both of its halves say.
func p7CollabNowOf(body any) (source.CollabNow, bool) {
	r, ok := p7RoomRow(body)
	if !ok {
		return source.CollabNow{}, false
	}
	consent, ok1 := r["consent"].(bool)
	on, ok2 := r["on"].(bool)
	if !ok1 || !ok2 {
		return source.CollabNow{}, false
	}
	hosted := "unknown"
	if h, _ := r["hosted"].(string); h == "verified" || h == "not_hosted" {
		hosted = h
	}
	return source.CollabNow{Consent: consent, Hosted: hosted, On: on && consent && hosted == "verified"}, true
}

// p7MergeMessages is mergeMessages: by id, oldest first (the later of two with one id).
func p7MergeMessages(held, more []source.RoomMessage) []source.RoomMessage {
	if len(more) == 0 {
		return held
	}
	byID := make(map[int64]source.RoomMessage, len(held)+len(more))
	for _, m := range held {
		byID[m.ID] = m
	}
	for _, m := range more {
		byID[m.ID] = m
	}
	out := make([]source.RoomMessage, 0, len(byID))
	for _, m := range byID {
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

var p7NotInitial = regexp.MustCompile(`[^a-zA-Z0-9]`)

// p7InitialsOf is initialsOf: two letters for an avatar.
func p7InitialsOf(username string) string {
	letters := p7NotInitial.ReplaceAllString(strings.TrimPrefix(username, "@"), "")
	if len(letters) > 2 {
		letters = letters[:2]
	}
	if letters == "" {
		return "?"
	}
	return strings.ToUpper(letters)
}

// p7IsRoomCard is isRoomCard: the card the sandbox names, or (an older one) its agent's.
func p7IsRoomCard(room source.ChatRoomNow, id, name string) bool {
	if room.CardID != nil {
		return *room.CardID == id
	}
	return room.AgentName == name
}

// p7MentionsAgent is mentionsAgent: `@agent`, any case, as a word of its own —
// /(^|[^A-Za-z0-9_.@-])@agent(?![A-Za-z0-9_-])/i, scanned by hand (RE2 has no
// look-ahead). Every letter of it is ASCII, so bytes compare as the regex does.
func p7MentionsAgent(text string) bool {
	word := func(b byte, extra string) bool {
		return b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9' || strings.IndexByte(extra, b) >= 0
	}
	for at := 0; at+6 <= len(text); at++ {
		if text[at] != '@' || !strings.EqualFold(text[at+1:at+6], "agent") {
			continue
		}
		if at > 0 && word(text[at-1], "_.@-") {
			continue
		}
		if end := at + 6; end < len(text) && word(text[end], "_-") {
			continue
		}
		return true
	}
	return false
}

// p7ComposerRoute is composerRoute: turn | post | ask.
func p7ComposerRoute(role, text string) string {
	if role != "member" {
		return "turn"
	}
	if p7MentionsAgent(text) {
		return "ask"
	}
	return "post"
}

var p7MemberSplit = regexp.MustCompile(`[` + jsSpace + `,]+`)

// p7TypedMembers is typedMembers: usernames split on blanks and commas, de-duplicated, at most 20.
func p7TypedMembers(typed string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, u := range p7MemberSplit.Split(typed, -1) {
		u = jsLower(strings.TrimPrefix(jsTrim(u), "@"))
		if u == "" || seen[u] {
			continue
		}
		seen[u] = true
		out = append(out, u)
	}
	if len(out) > 20 {
		out = out[:20]
	}
	return out
}

// p7TimeUntil is room-invite-time.ts · timeUntil: "24 h", "3 days", "40 min"; false once past.
func p7TimeUntil(at, now float64) (string, bool) {
	const minute, hour, day = 60_000.0, 3_600_000.0, 86_400_000.0
	ms := at - now
	if math.IsNaN(ms) || math.IsInf(ms, 0) || ms <= 0 {
		return "", false
	}
	if ms >= 2*day {
		return jsNum(jsRound(ms/day)) + " days", true
	}
	if ms >= hour {
		return jsNum(jsRound(ms/hour)) + " h", true
	}
	rounded := math.Ceil(ms/minute) * minute
	if rounded == hour {
		return "1 h", true
	}
	return strings.TrimSuffix(inDuration(rounded), "m") + " min", true
}
