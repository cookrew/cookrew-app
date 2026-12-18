package app

import (
	"math"
	"strconv"
	"time"

	"github.com/egoist/mygo/ui"
)

// The HITL box's rules on the bar (owner 2026-12-05; shared/hitl-book.ts): a
// face stays until its reason is handled. A reply leaves when it is read (its
// face tapped, its full view open with the window in view, or ✓); a waiting
// agent when it stops waiting or its wait is dismissed (✓); an artifact once
// it is looked at. – only folds the card away: the face stays.
// The open card's face is held where it stood, so a second tap reaches it.

// m17HitlReason is why an agent's face is in the bar, as its card's buttons act on it.
type m17HitlReason struct {
	id      string
	name    string
	why     string // waiting | reply
	since   *float64
	machine string // another machine's agent: its id there
}

// m17ReasonOf is a local agent's reason, or false when it has none the buttons can name.
func m17ReasonOf(a FleetAgent) (m17HitlReason, bool) {
	why := map[string]string{"waiting": "waiting", "replied": "reply"}[a.Phase]
	if why == "" || a.PhaseSince == nil {
		return m17HitlReason{}, false
	}
	return m17HitlReason{id: a.ID, name: a.Name, why: why, since: a.PhaseSince}, true
}

// m17RemoteReasonOf is another machine's agent's reason.
func m17RemoteReasonOf(e m17RemoteAgent) (m17HitlReason, bool) {
	if e.Since == nil || (e.Why != "waiting" && e.Why != "reply") {
		return m17HitlReason{}, false
	}
	return m17HitlReason{id: e.AgentID, name: e.Name, why: e.Why, since: e.Since, machine: e.MachineID}, true
}

// m17HitlRead is ✓: a reply read on its tracker, a wait dismissed (that wait only).
func (s *Store) m17HitlRead(r m17HitlReason) {
	s.m17BarClose()
	if r.why == "reply" {
		if r.machine != "" {
			s.m17RemoteTurnSeen(r.machine, r.id)
		} else {
			s.m17TurnSeen(r.id)
		}
		return
	}
	mark := hitlMarkRead("wait", r.id, *r.since)
	if r.machine != "" {
		s.m17RemoteMarks(r.machine, []hitlMark{mark})
	} else {
		s.m17Marks([]hitlMark{mark})
	}
}

// m17HitlLater is –: the card folds away and nothing else. The agent keeps its
// state and its face stays in the bar, to be dealt with later (owner 12-05).
func (s *Store) m17HitlLater(_ m17HitlReason) {
	s.m17BarClose()
}

// m17ButtonLook is how a card's × is drawn, which ✓ and – are drawn as.
type m17ButtonLook struct {
	size, radius, font float32
	// lift raises the glyph (the wait card's × is set 1 up); edged puts it on the
	// card's paper with its hairline (the crew card's corner ×).
	lift  float32
	edged bool
}

// The wait card's × (BarWaitCard.tsx · .wc-card-x): 28 across, radius 8, its glyph 18.
var m17WaitX = m17ButtonLook{size: 28, radius: 8, font: 18, lift: 1}

// m17ButtonGap is the room between ✓, – and the ×.
const m17ButtonGap = 4

// m17HitlButton is one round button as a card's × is drawn.
func m17HitlButton(c *ui.Context, k Ink, look m17ButtonLook, glyph, label, key string, tap func()) {
	el := ui.Box(c).Size(look.size, look.size).Radius(k.R(look.radius)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		t := ui.Text(c, glyph).Font(Mono).FontSize(look.font).TextColor(k.Muted)
		if look.lift != 0 {
			t.LineHeight(1).Translate(0, -look.lift)
		}
	})
	if look.edged {
		el.Background(k.Card).Border(1, k.Hair2)
	}
	tapFeel(el.Key(key).Label(label).Tooltip(label).OnClick(tap), k.Ink, k.R(look.radius))
}

// m17HitlButtons are ✓ and –, left to right, inline in the row they are placed
// in, just before the card's ×; none for an agent with no reason.
func (s *Store) m17HitlButtons(c *ui.Context, k Ink, r *m17HitlReason, look m17ButtonLook) {
	if r == nil {
		return
	}
	reason := *r
	m17HitlButton(c, k, look, "✓", "Got it", "bar-hitl-read", func() { s.m17HitlRead(reason) })
	m17HitlButton(c, k, look, "–", "Later", "bar-hitl-later", func() { s.m17HitlLater(reason) })
}

// m17ButtonsW is how wide n buttons stand, m17ButtonGap apart.
func m17ButtonsW(look m17ButtonLook, n int) float32 {
	if n <= 0 {
		return 0
	}
	return float32(n)*look.size + float32(n-1)*m17ButtonGap
}

// m17LocalReason is a bar card's local agent's reason, nil for none.
func m17LocalReason(a FleetAgent) *m17HitlReason {
	if r, ok := m17ReasonOf(a); ok {
		return &r
	}
	return nil
}

// m17HeldFaces is bar-inbox.ts · withHeld for the agents: the open card's face
// stays where it stood though it was handled the moment its card opened.
func (s *Store) m17HeldFaces(faces []p6Face) []p6Face {
	b := s.m17.bar
	if b == nil || b.Kind != "agent" || b.heldFace == nil {
		return faces
	}
	key := p6FaceKey(*b.heldFace)
	for _, f := range faces {
		if p6FaceKey(f) == key {
			return faces
		}
	}
	at := min(b.heldFaceAt, len(faces))
	return append(append(append([]p6Face{}, faces[:at]...), *b.heldFace), faces[at:]...)
}

// m17HeldItems is withHeld for this machine's artifacts.
func (s *Store) m17HeldItems(items []m17Artifact) []m17Artifact {
	b := s.m17.bar
	if b == nil || b.Kind != "item" || b.Machine != "" || b.heldItem == nil {
		return items
	}
	for _, e := range items {
		if e.ID == b.heldItem.ID {
			return items
		}
	}
	at := min(b.heldItemAt, len(items))
	return append(append(append([]m17Artifact{}, items[:at]...), *b.heldItem), items[at:]...)
}

// p6FaceKey is a face's key in the stack: its agent's id, or `remote:<machine>:<id>`.
func p6FaceKey(f p6Face) string {
	if f.remote != nil {
		return m17RemoteFaceKey(f.remote.MachineID, f.remote.AgentID)
	}
	return f.a.ID
}

// m17TapAgent is BarGroups.tsx · tapAgent for this machine's faces: the card
// opens (its face held) and a reply is read; the second tap goes on.
func (s *Store) m17TapAgent(f p6Face) {
	id, away := f.a.ID, f.isAway
	if b := s.m17.bar; b != nil && b.Kind == "agent" && b.ID == id && b.Away == away {
		s.m17BarOpen("agent", id, away, s.m17.face[id], s.m17.faceSeen[id])
		return
	}
	at := s.m17FaceIndex(id)
	s.m17BarOpen("agent", id, away, s.m17.face[id], s.m17.faceSeen[id])
	if b := s.m17.bar; b != nil && b.ID == id {
		held := f
		b.heldFace, b.heldFaceAt = &held, at
	}
	// In chat an avatar is only navigation. Got it is a separate action in the feed.
	if !s.agentsChatEnabled() && f.a.Phase == "replied" {
		s.m17TurnSeen(id)
	}
}

// m17TapRemoteAgent is tapAgent for another machine's face: its card, and its
// reply read there once the card is up (remote-open.ts · readRemoteReply).
func (s *Store) m17TapRemoteAgent(f p6Face) {
	e := f.remote
	key := m17RemoteFaceKey(e.MachineID, e.AgentID)
	at := s.m17FaceIndex(key)
	s.m17BarOpenRemote("agent", key, e.MachineID, e.AgentID, s.m17.face[key], s.m17.faceSeen[key], e.At)
	b := s.m17.bar
	if b == nil || b.ID != key {
		return
	}
	held := f
	b.heldFace, b.heldFaceAt = &held, at
	if !s.agentsChatEnabled() && e.Why == "reply" {
		s.m17RemoteTurnSeen(e.MachineID, e.AgentID)
	}
}

// m17TapItem is tapItem for this machine's artifacts: its card (its face held), and it is seen.
func (s *Store) m17TapItem(a m17Artifact) {
	if b := s.m17.bar; b != nil && b.Kind == "item" && b.ID == a.ID && b.Machine == "" {
		s.m17BarOpen("item", a.ID, false, s.m17.face[a.ID], s.m17.faceSeen[a.ID])
		return
	}
	at := 0
	for i, e := range s.m17HeldItems(s.m17ArtifactInbox()) {
		if e.ID == a.ID {
			at = i
		}
	}
	s.m17BarOpen("item", a.ID, false, s.m17.face[a.ID], s.m17.faceSeen[a.ID])
	if b := s.m17.bar; b != nil && b.ID == a.ID {
		held := a
		b.heldItem, b.heldItemAt = &held, at
	}
	s.m17Seen(a.ID, a.At)
}

// m17FaceIndex is where a face stands in the agents' whole order.
func (s *Store) m17FaceIndex(key string) int {
	for i, f := range s.m17HeldFaces(s.p6AgentFaces()) {
		if p6FaceKey(f) == key {
			return i
		}
	}
	return 0
}

// m17ItemNews marks an artifact read when it is news (openItem: a full view opened is a look).
func (s *Store) m17ItemNews(id string) {
	for _, e := range s.m17ArtifactInbox() {
		if e.ID == id {
			s.m17Seen(id, e.At)
			return
		}
	}
}

// m17InView is page-in-view.ts · pageInView: the window shown and in front.
func (s *Store) m17InView() bool { return !s.m17.blurred && m17PageVisible() }

// SetWindowFocused is the window's focus as the shell hears it (OnFocus, OnBlur).
// Coming back to a locked window offers the finger again (account_lock.go).
func (s *Store) SetWindowFocused(on bool) {
	s.m17.blurred = !on
	if l := s.account.lock; on && l != nil {
		l.touchAsked = false
	}
	if on {
		s.remoteFocused()
	}
}

// m17LookPass is what each frame sees: a reply in full view with the window in
// view is read (TerminalOverlay.tsx · acknowledge-on-view), and so is each
// change of an artifact shown in full or on its card; a snooze's end redraws.
func (s *Store) m17LookPass() {
	s.m17.ensure()
	s.m17FullSeen()
	a := s.m17art()
	if s.item != "" && s.m17InView() {
		if e, ok := a.entries[s.item]; ok && hitlItemSeenAt(a.hitl, e.ID) < e.At {
			s.m17Seen(e.ID, e.At)
		}
	}
	if b := s.m17.bar; b != nil && b.Kind == "item" {
		if b.Machine == "" {
			if e, ok := a.entries[b.ID]; ok && hitlItemSeenAt(a.hitl, e.ID) < e.At {
				s.m17Seen(e.ID, e.At)
			}
		} else if b.p7Item != nil {
			for _, e := range s.m17RemoteItems() {
				if m17RemoteFaceKey(e.MachineID, e.ID) == b.ID {
					s.m17RemoteSeen(e.MachineID, e.ID, e.At)
				}
			}
		}
	}
	s.m17WakeAtSnoozeEnd()
}

// m17FullSeen reads the reply of the agent in full view, once per reply.
func (s *Store) m17FullSeen() {
	if s.full == "" || s.agentsChatEnabled() {
		s.m17.fullSeen = ""
		return
	}
	_, ag := s.m17AwayAgent(s.full)
	if ag == nil || ag.Phase != "replied" {
		s.m17.fullSeen = ""
		return
	}
	since := "?"
	if ag.PhaseSince != nil {
		since = strconv.FormatFloat(*ag.PhaseSince, 'f', -1, 64)
	}
	key := ag.ID + "@" + since
	if s.m17.fullSeen == key || !s.m17InView() {
		return
	}
	s.m17.fullSeen = key
	s.m17TurnSeen(ag.ID)
}

// m17WakeAtSnoozeEnd asks for a frame when the next snooze, here or on another machine, runs out.
func (s *Store) m17WakeAtSnoozeEnd() {
	now := nowMs()
	soonest, found := hitlNextSnoozeEnd(s.m17art().hitl, now)
	for id := range s.m17.remoteLogs {
		if at, ok := hitlNextSnoozeEnd(s.m17RemoteBook(id), now); ok && (!found || at < soonest) {
			soonest, found = at, true
		}
	}
	if !found || s.m17.snoozeWake == soonest {
		return
	}
	s.m17.snoozeWake = soonest
	s.wakeAfter(time.Duration(math.Max(0, soonest-now)+1) * time.Millisecond)
}
