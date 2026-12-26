package app

import (
	"encoding/json"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// A ROOM MEMBER'S OWN READS (owner 12-20: 沙箱群聊里面应该各自处理自己的已读，目前是只有owner可以划掉).
// The sandbox's reply ledger is its owner's. A member's Got it went to a route members are not
// given, so it was refused and the reply came back; and the owner's reads hid replies from every
// member. In a member's app a read is now that member's alone: kept on their own device, by room,
// and the ledger's seenAt is not read there. Nothing goes to the sandbox, so the owner's view and
// every other member's stay as they were.

// memberReadsPrefix keys a room's reads in the device's store; the room's owner and device follow.
const memberReadsPrefix = "cookrew.room-reads:"

// memberRead is one agent's reply a member read: the turn it closed, and the reply's end.
type memberRead struct {
	Phase float64 `json:"p"`           // slipSince when read
	Since float64 `json:"s"`           // the phase's since when read
	Ended float64 `json:"e,omitempty"` // the reply's endedAt; 0 when the ledger had not finished it
}

// memberReads is a member's reads in one room, kept where the device keeps its own things.
type memberReads struct {
	kept  keptKV // nil keeps them for this run only
	key   string
	marks map[string]memberRead
}

// newMemberReads loads a room's reads from kept (nil: none kept, nothing loaded).
func newMemberReads(kept keptKV, owner, deviceID string) *memberReads {
	r := &memberReads{kept: kept, key: memberReadsPrefix + owner + "/" + deviceID, marks: map[string]memberRead{}}
	if kept == nil {
		return r
	}
	if raw, ok := kept.Get(r.key); ok {
		var marks map[string]memberRead
		if json.Unmarshal([]byte(raw), &marks) == nil && marks != nil {
			r.marks = marks
		}
	}
	return r
}

func (r *memberReads) mark(id string, m memberRead) {
	next := make(map[string]memberRead, len(r.marks)+1)
	for k, v := range r.marks {
		next[k] = v
	}
	next[id] = m
	r.marks = next
	if r.kept == nil {
		return
	}
	if raw, err := json.Marshal(next); err == nil {
		_ = r.kept.Set(r.key, string(raw)) // a store that refuses keeps the read for this run
	}
}

// memberMark is the member's read of a, if any.
func (s *Store) memberMark(id string) (memberRead, bool) {
	if s.member == nil || s.member.reads == nil {
		return memberRead{}, false
	}
	m, ok := s.member.reads.marks[id]
	return m, ok
}

// turnSeen is whether the reader of this app has read r: the ledger's seenAt for the owner, the
// member's own mark in a room.
func (s *Store) turnSeen(a FleetAgent, r source.TurnRecord) bool {
	return s.replySeen(a, r.SeenAt != nil, r.EndedAt)
}

// replySeen is turnSeen for a reply known by its end and by whether the ledger keeps a read of it:
// a ledger's record, or what the agent's machine said of its newest reply (FleetLastReply).
func (s *Store) replySeen(a FleetAgent, kept bool, endedAt float64) bool {
	if s.member == nil {
		return kept
	}
	m, ok := s.memberMark(a.ID)
	return ok && m.Ended > 0 && endedAt > 0 && endedAt <= m.Ended
}

// memberReadCurrent is a member's read of the turn a stands in now (it outlives a restart, as the
// owner's ledger does).
func (s *Store) memberReadCurrent(a FleetAgent) bool {
	m, ok := s.memberMark(a.ID)
	return ok && m.Phase == s.slipSince(a) && m.Since == chatPhaseSince(a)
}

// memberMarkRead is Got it in a member's app: the reply leaves this member's feed at once and
// stays read on this device. Nothing is written to the sandbox.
func (s *Store) memberMarkRead(a FleetAgent) {
	mark := chatRead{s.slipSince(a), chatPhaseSince(a), nowMs()}
	if s.chatReadAt == nil {
		s.chatReadAt = map[string]chatRead{}
	}
	s.chatReadAt[a.ID] = mark
	delete(s.chatBubbleOpen, a.ID)
	read := memberRead{Phase: mark.phase, Since: mark.since}
	if reply := s.latestChatReply(a); reply != nil && !turnRecordOpen(*reply) {
		read.Ended = reply.EndedAt
	}
	if s.member.reads == nil {
		s.member.reads = newMemberReads(nil, s.member.owner, "")
	}
	s.member.reads.mark(a.ID, read)
	if s.update != nil {
		s.update(func() {})
	}
}
