package app

import "fmt"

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
)

// memberMakes is Enter on a member's box holding a new agent's pick: the words make it in the room. False when
// the box is for someone else, holds no pick, or has no words (the member's other sends take it then).
func (s *Store) memberMakes(to string, rows []whoRow) bool {
	p := &s.pr
	if s.member == nil || to != "" || !p.newPick || p.busy {
		return false
	}
	text := *s.promptDraft(to)
	arts, item := s.promptArtifacts(), s.attachedItem(to)
	plan := planSend(text, to, s.full, mentionIn(text, to, rows))
	if plan.Kind != "new" {
		return false
	}
	s.makeNew(plan.Words, item, arts, rows)
	p.newPick = false
	return true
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
