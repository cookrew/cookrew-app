package app

// AN AGENT AT REST IS NOT ASKED WHETHER IT WAS READ: ITS MACHINE SAYS.
//
// WHAT WAS MEASURED (2026-12-26, one Mac, 252 agents, 244 of them offline). An agent gone offline
// stands as a slip while its last reply is unread, so every window, console and phone asked the
// ledger of every offline agent for its newest turn as it opened: 249 asks, to learn that 178
// replies were read, 37 were not and 29 agents had never answered. Right after a start those asks
// waited up to 1.7 s behind one another on the machine.
//
// WHAT IS SAID. The machine's fleet carries each offline agent's newest reply, its end and whether
// its person's read is kept (FleetAgent.LastReply, src/main/fleet/rest-reply.ts): read from the
// turns GET /turns answers with, and read again when a mark is written. An agent so told is not
// asked. One that is not (an older machine, a ledger its machine has not read yet) is asked as
// before (slip_tail.go).
//
// THE NEWER OF THE TWO. A tail is still asked for when a slip draws its round, and again when a
// read made here lands (chatReadLanded): it answers in a few milliseconds, the fleet's delta some
// hundreds later. So a tail asked for after the machine said what it still says is the newer of
// the two and is read as before; once the machine says another thing, that is. A read made on
// another device reaches a slip, and a block that stood in the feed (chatUnread), that way: the
// machine says it, and nothing is asked.

// sameLastReply is whether a machine said the same of an agent's newest reply twice (nil: nothing).
func sameLastReply(x, y *FleetLastReply) bool {
	if x == nil || y == nil {
		return x == y
	}
	if x.Seen != y.Seen || (x.EndedAt == nil) != (y.EndedAt == nil) {
		return false
	}
	return x.EndedAt == nil || *x.EndedAt == *y.EndedAt
}

// slipWord is what a view reads of an agent at rest from its machine's word.
type slipWord int

const (
	// slipUntold: the machine's word is not the one to read (it said nothing, or a tail asked for
	// since is the newer of the two): the ledger is.
	slipUntold slipWord = iota
	// slipToldNone: the agent never answered with words.
	slipToldNone
	// slipToldUnread and slipToldRead: its newest reply, not read or read by the reader of this app.
	slipToldUnread
	slipToldRead
)

// slipTold is what a's machine says of its newest reply, when that is what is read of an agent at
// rest: the machine said, and no tail asked for since holds the ledger's own answer.
func (s *Store) slipTold(a FleetAgent) slipWord {
	if a.Phase != "offline" || a.LastReply == nil {
		return slipUntold
	}
	// A tail that has not answered holds no word (slipHist.told), and the machine's is one.
	if h := s.slips.hist[a.ID]; h != nil && sameLastReply(h.told, a.LastReply) {
		return slipUntold
	}
	switch word := a.LastReply; {
	case word.EndedAt == nil:
		return slipToldNone
	case s.replySeen(a, word.Seen, *word.EndedAt):
		return slipToldRead
	}
	return slipToldUnread
}
