package app

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
)

// A ROOM MEMBER MAKES AN AGENT FOR THEMSELVES (owner 12-20: 「@之后可以prompt对应的agent或者新建agent给自己干活」).
// The member's box offers the owner's one new-agent pick ("@" → NEW AGENT → harness, the lists' + NEW); its words
// make the agent through the room (source.Remote · CreateTerminal → main/room/room-make.ts), under the owner's
// collaboration switch. The sandbox says who made it, and every view's agent row shows it (FleetAgent.MadeBy).

// roomHarnesses are the harnesses a sandbox has (sandbox/template/build.mjs; room-make.ts · ROOM_HARNESSES).
var roomHarnesses = []string{"Claude Code", "Codex"}

// roomAgentsMost is room-make.ts · ROOM_AGENTS_MOST: live agents in one sandbox at most.
const roomAgentsMost = 5

var (
	roomAgentsFull     = fmt.Sprintf("This sandbox already runs %d agents, its most. Stop one before making another.", roomAgentsMost)
	roomHarnessRefused = "That harness is not in this sandbox: pick Claude Code or Codex."
	roomStillMaking    = "The sandbox is still making that agent: it shows here when it is ready. Send again to check."
)

// memberMakes is Enter on a member's box holding a new agent's pick: the words make it in the room. False when
// the box is for someone else, holds no pick, or has no words (the member's other sends take it then).
func (s *Store) memberMakes(to string, rows []whoRow) bool {
	p := &s.pr
	if s.member == nil || to != "" || !p.newPick {
		return false
	}
	// A make on its way holds the box: Enter again is not the words said a second time.
	if p.busy {
		return true
	}
	text := *s.promptDraft(to)
	arts, item := s.promptArtifacts(), s.attachedItem(to)
	plan := planSend(text, to, s.full, mentionIn(text, to, rows))
	if plan.Kind != "new" {
		return false
	}
	// The pick stays until the agent is made: asked again, the words make that same one (memberMakeID).
	s.makeNew(plan.Words, item, arts, rows)
	return true
}

// memberMakeID is the request id of the make for these words on this harness: the same while they are asked
// again, so a retry after a lost answer reaches the agent already made, never a second one (room-make.ts).
func (s *Store) memberMakeID(harness, prompt string) string {
	key := harness + "\x00" + prompt
	if s.member.makeKey == key && s.member.makeID != "" {
		return s.member.makeID
	}
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return ""
	}
	s.member.makeKey, s.member.makeID = key, hex.EncodeToString(b)
	return s.member.makeID
}

// memberMade lets go of a make that answered: the next words are a new ask.
func (s *Store) memberMade() {
	if s.member != nil {
		s.member.makeKey, s.member.makeID = "", ""
		s.pr.newPick = false
	}
}

// madeByWords is the row's word for who made an agent: "by @name", "" for the owner's own.
func madeByWords(a FleetAgent) string {
	if a.MadeBy == "" {
		return ""
	}
	return "by @" + a.MadeBy
}

// joinMeta is two words of a row's line with a dot between, either one alone when the other is "".
func joinMeta(a, b string) string {
	switch {
	case a == "":
		return b
	case b == "":
		return a
	}
	return a + " · " + b
}
