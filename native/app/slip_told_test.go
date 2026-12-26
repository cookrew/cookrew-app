package app

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// What an agent's machine says of its newest reply (slip_told.go): told, an agent at rest is not
// asked, and which of the machine's word and a tail asked for is the one read.

// toldUnread and toldRead are what a machine says of a reply that ended at `at`; toldNone what it
// says of an agent that never answered with words.
func toldUnread(at float64) *FleetLastReply { return &FleetLastReply{EndedAt: &at} }
func toldRead(at float64) *FleetLastReply   { return &FleetLastReply{EndedAt: &at, Seen: true} }
func toldNone() *FleetLastReply             { return &FleetLastReply{} }

// unreadAtRest is whether a stands unread, by the slip's reading and by the reading of a block that
// stood in the feed: the two are one.
func unreadAtRest(t *testing.T, s *Store, a FleetAgent) bool {
	t.Helper()
	slip := s.slipUnreadOffline(a)
	s.chatShown = map[string]bool{a.ID: true}
	if block := s.chatUnread(a); block != slip {
		t.Fatalf("unread %v by the slip, %v by the block that stood", slip, block)
	}
	return slip
}

// The machine told of them, agents at rest are not asked: the unread one stands as a slip, the
// read one and the one that never answered rest.
func TestAgentAtRestToldByItsMachineIsNotAsked(t *testing.T) {
	// The ledger holds an unread reply for every one of them: what is read is the machine's word.
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, _ := tailStore(t, src)
	for _, c := range []struct {
		name   string
		told   *FleetLastReply
		unread bool
	}{
		{"unread", toldUnread(405), true},
		{"read", toldRead(405), false},
		{"never answered", toldNone(), false},
	} {
		a := FleetAgent{ID: c.name, Phase: "offline", LastReply: c.told}
		for range 3 {
			if got := s.slipUnreadOffline(a); got != c.unread {
				t.Errorf("%s: unread %v", c.name, got)
			}
		}
		if got := s.slipLive(a); got != c.unread {
			t.Errorf("%s: stands as a slip %v", c.name, got)
		}
		if s.slips.hist[a.ID] != nil {
			t.Errorf("%s: a tail of its ledger is held", c.name)
		}
	}
	if got := src.asked(); len(got) != 0 {
		t.Fatalf("asked for tails %v of agents their machine told of", got)
	}
}

// An agent that never answered with words has nothing in its ledger to be read: its terminal's
// last report says whether a reply stands, as when its whole ledger was asked for.
func TestAgentToldToHaveNeverAnsweredIsReadByItsLastReport(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, _ := tailStore(t, src)
	a := FleetAgent{ID: "new", Phase: "offline", LastReply: toldNone()}
	s.Activity = map[string]Activity{a.ID: {TerminalID: a.ID, Phase: "replied"}}
	if !s.slipUnreadOffline(a) {
		t.Fatal("its last report says it replied, and it does not stand as a slip")
	}
	s.Activity = map[string]Activity{a.ID: {TerminalID: a.ID, Phase: "idle"}}
	if s.slipUnreadOffline(a) {
		t.Fatal("it never answered and its last report says idle: it stands as a slip")
	}
	// A reply the ledger holds is the ledger's to say: the last report is not asked.
	b := FleetAgent{ID: "old", Phase: "offline", LastReply: toldRead(405)}
	s.Activity = map[string]Activity{b.ID: {TerminalID: b.ID, Phase: "replied"}}
	if s.slipUnreadOffline(b) {
		t.Fatal("read, it stands as a slip by its last report")
	}
	if got := src.asked(); len(got) != 0 {
		t.Fatalf("asked for tails %v", got)
	}
}

// In a room a read is the member's own (member_reads.go): the owner's, which the machine tells,
// is not read there, and the member's mark is held against the end the machine tells.
func TestRoomMemberReadsTheToldReplyByTheirOwnMark(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, _ := tailStore(t, src)
	s.member = &roomMember{owner: "host"}
	a := FleetAgent{ID: "rest", Phase: "offline", LastReply: toldRead(405)}
	if !s.slipUnreadOffline(a) {
		t.Fatal("the owner's read hid the reply from a member")
	}
	s.member.reads = newMemberReads(nil, "host", "")
	s.member.reads.mark(a.ID, memberRead{Ended: 300})
	if !s.slipUnreadOffline(a) {
		t.Fatal("the member's read of an older reply read the newest one")
	}
	s.member.reads.mark(a.ID, memberRead{Ended: 405})
	if s.slipUnreadOffline(a) {
		t.Fatal("read by the member, it still stands")
	}
	// A reply whose end the ledger does not have is no member's read one, as from the ledger itself.
	a.LastReply = toldRead(0)
	if !s.slipUnreadOffline(a) {
		t.Fatal("a reply with no end was taken for the one the member read")
	}
	// Told unread by the owner, read by the member: the member's.
	a.LastReply = toldUnread(405)
	if s.slipUnreadOffline(a) {
		t.Fatal("the member's own read does not stand against a reply its owner has not read")
	}
	if got := src.asked(); len(got) != 0 {
		t.Fatalf("asked for tails %v", got)
	}
}

// A slip draws its round from a tail, and a read made here is read back from one: asked for after
// the machine said what it still says, the tail is the newer of the two. Once the machine says
// another thing, that is.
func TestNewerOfTheMachinesWordAndATailIsRead(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "rest", Phase: "offline", LastReply: toldUnread(405)}
	if !s.slipUnreadOffline(a) {
		t.Fatal("told unread, it does not stand as a slip")
	}
	// The slip draws its round: eight turns, once.
	for range 3 {
		s.slipRound(a, "done", TurnView{})
		s.slipUnreadOffline(a)
		desk.settle(a.ID)
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRound}) {
		t.Fatalf("asked for tails %v, want the slip's round once", got)
	}
	if !unreadAtRest(t, s, a) {
		t.Fatal("its round read, the unread reply no longer keeps the slip")
	}

	// A read made here lands in the ledger. The machine's next word is some hundred milliseconds
	// away: the tail read again is the newer one.
	read := 500.0
	src.mu.Lock()
	src.ledger[39].SeenAt = &read
	src.mu.Unlock()
	s.chatReadLanded(a.ID)
	s.slipUnreadOffline(a)
	desk.landedTo(2)
	if unreadAtRest(t, s, a) {
		t.Fatal("the read is in the ledger, and the slip stands on what the machine said before it")
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRound, slipTailRound}) {
		t.Fatalf("asked for tails %v, want the round read again once", got)
	}

	// The machine says so too.
	a.LastReply = toldRead(405)
	if unreadAtRest(t, s, a) {
		t.Fatal("read by the ledger and by its machine, it stands as a slip")
	}
	// It woke, answered and went offline again: its machine's word is newer than the tail held.
	a.LastReply = toldUnread(905)
	if !unreadAtRest(t, s, a) {
		t.Fatal("a newer reply its machine tells of is hidden by the tail held")
	}
	// And read on another device: nothing is asked for it to show here.
	a.LastReply = toldRead(905)
	if unreadAtRest(t, s, a) {
		t.Fatal("a read its machine tells of does not reach the slip")
	}
	if got := src.asked(); len(got) != 2 {
		t.Fatalf("asked for tails %v", got)
	}
}

// A slip that holds its round is told of a read made on another device by the machine's next
// word, with nothing asked.
func TestReadMadeElsewhereReachesASlipThatHoldsItsRound(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "rest", Phase: "offline", LastReply: toldUnread(405)}
	s.slipRound(a, "done", TurnView{})
	desk.settle(a.ID)
	if !unreadAtRest(t, s, a) {
		t.Fatal("unread by its machine and by its ledger, it does not stand as a slip")
	}
	a.LastReply = toldRead(405)
	if unreadAtRest(t, s, a) {
		t.Fatal("its machine says the reply was read, and the slip stands on the tail held")
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRound}) {
		t.Fatalf("asked for tails %v", got)
	}
}

// A tail asked for before the machine said anything says nothing of what the machine says later.
func TestMachinesFirstWordIsReadOverATailAskedBefore(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "rest", Phase: "offline"}
	s.slipUnreadOffline(a)
	desk.settle(a.ID)
	if !s.slipUnreadOffline(a) {
		t.Fatal("not told, its ledger's unread reply does not keep the slip")
	}
	a.LastReply = toldRead(405)
	if s.slipUnreadOffline(a) {
		t.Fatal("its machine says the reply was read, and the slip stands on the tail asked before")
	}
	a.LastReply = nil // an older machine again: the tail held is all there is
	if !s.slipUnreadOffline(a) {
		t.Fatal("told nothing, the tail held is not read")
	}
	if got := src.asked(); !reflect.DeepEqual(got, []int{slipTailRest}) {
		t.Fatalf("asked for tails %v, want the newest turn once", got)
	}
}

// A word about an agent's rest says nothing of an agent that is not at rest: a block of its that
// stood is read by its ledger.
func TestWordOfAnAgentsRestIsNotReadOfOneNoLongerAtRest(t *testing.T) {
	src := &tailSource{accountSource: &accountSource{}, ledger: ledgerOf(40)}
	s, desk := tailStore(t, src)
	a := FleetAgent{ID: "back", Phase: "idle", LastReply: toldRead(405)}
	s.chatShown = map[string]bool{a.ID: true}
	s.chatUnread(a)
	desk.settle(a.ID)
	if !s.chatUnread(a) {
		t.Fatal("a block that stood left by a word about its agent's last rest")
	}
}

func TestSameLastReply(t *testing.T) {
	for _, c := range []struct {
		name string
		x, y *FleetLastReply
		want bool
	}{
		{"nothing said twice", nil, nil, true},
		{"nothing, then never answered", nil, toldNone(), false},
		{"never answered, then nothing", toldNone(), nil, false},
		{"never answered twice", toldNone(), toldNone(), true},
		{"never answered, then a reply with no end", toldNone(), toldUnread(0), false},
		{"the same unread reply", toldUnread(405), toldUnread(405), true},
		{"the same read reply", toldRead(405), toldRead(405), true},
		{"a reply, then its read", toldUnread(405), toldRead(405), false},
		{"a reply, then a newer one", toldUnread(405), toldUnread(905), false},
		{"a read reply, then a newer read one", toldRead(405), toldRead(905), false},
	} {
		if got := sameLastReply(c.x, c.y); got != c.want {
			t.Errorf("%s: same %v", c.name, got)
		}
		if got := sameLastReply(c.y, c.x); got != c.want {
			t.Errorf("%s, the other way round: same %v", c.name, got)
		}
	}
}

// What a machine says of an offline agent's newest reply as its feed carries it, and an agent's
// delta puts its row's word in the place of the one held.
func TestLastReplyIsReadFromTheFeed(t *testing.T) {
	for _, c := range []struct {
		row  string
		want *FleetLastReply
	}{
		{`{"id":"a","phase":"offline"}`, nil},
		{`{"id":"a","phase":"offline","lastReply":{}}`, toldNone()},
		{`{"id":"a","phase":"offline","lastReply":{"endedAt":405}}`, toldUnread(405)},
		{`{"id":"a","phase":"offline","lastReply":{"endedAt":405,"seen":true}}`, toldRead(405)},
		{`{"id":"a","phase":"offline","lastReply":{"endedAt":0}}`, toldUnread(0)},
	} {
		var a FleetAgent
		if err := json.Unmarshal([]byte(c.row), &a); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(a.LastReply, c.want) {
			t.Errorf("%s: read as %+v", c.row, a.LastReply)
		}
	}

	var snap FleetSnapshot
	for _, c := range []struct {
		event string
		want  *FleetLastReply
	}{
		{`{"type":"snapshot","snapshot":{"v":1,"rev":1,"workspaces":[{"id":"w","agents":[{"id":"a","phase":"offline"}]}]}}`, nil},
		{`{"type":"agent","rev":2,"workspaceId":"w","agent":{"id":"a","phase":"offline","lastReply":{"endedAt":405}}}`, toldUnread(405)},
		{`{"type":"agent","rev":3,"workspaceId":"w","agent":{"id":"a","phase":"offline","lastReply":{"endedAt":405,"seen":true}}}`, toldRead(405)},
		{`{"type":"agent","rev":4,"workspaceId":"w","agent":{"id":"a","phase":"thinking"}}`, nil},
		{`{"type":"agent","rev":5,"workspaceId":"w","agent":{"id":"a","phase":"offline","lastReply":{}}}`, toldNone()},
	} {
		var e FleetEvent
		if err := json.Unmarshal([]byte(c.event), &e); err != nil {
			t.Fatal(err)
		}
		if !snap.Apply(e) {
			t.Fatalf("%s: not folded", c.event)
		}
		if got := snap.Workspaces[0].Agents[0].LastReply; !reflect.DeepEqual(got, c.want) {
			t.Errorf("after %s the row says %+v", c.event, got)
		}
	}
}

// toldLedgers answers the end of the ledgers of the agents a test put on a page, and says which
// tails of each were asked for.
type toldLedgers struct {
	mu     sync.Mutex
	ledger map[string][]source.TurnRecord
	asks   map[string][]int
}

func (*toldLedgers) ForkTerminal(context.Context, string, *int) error { return nil }

func (l *toldLedgers) ListTurns(_ context.Context, id string) ([]source.TurnRecord, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.asks[id] = append(l.asks[id], slipTailAll)
	return slices.Clone(l.ledger[id]), nil
}

func (l *toldLedgers) ListTurnTail(_ context.Context, id string, n int) (source.TurnTail, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.asks[id] = append(l.asks[id], n)
	all := l.ledger[id]
	from := max(0, len(all)-n)
	return source.TurnTail{Turns: slices.Clone(all[from:]), Total: len(all)}, nil
}

func (l *toldLedgers) asked(id string) []int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.asks[id])
}

// toldOwn and toldFar are a way in's own source with those ledgers behind it: this machine's, and
// a machine read from another (remoteLike).
type toldOwn struct {
	*accountSource
	*toldLedgers
}

type toldFar struct {
	remoteLike
	*toldLedgers
}

// toldAgents are four agents at rest. Three their machine told of: one with an unread reply, one
// read by its owner, one that never answered. And one it has not told of yet, read in its ledger.
// Each one's last words are its own, and the unread one's are the newest of the page: its block
// stands at the feed's foot.
func toldAgents() ([]FleetAgent, *toldLedgers) {
	const day = 1796083200000.0 // after everything the fixture's agents said
	ledgerSaying := func(at float64, words string, read bool) []source.TurnRecord {
		out := ledgerOf(12)
		for i := range out {
			out[i].StartedAt += at
			out[i].EndedAt += at
		}
		out[11].Reply = words
		if read {
			seen := out[11].EndedAt + 1
			out[11].SeenAt = &seen
		}
		return out
	}
	read := ledgerSaying(day, "words its owner read", true)
	untold := ledgerSaying(day+1000, "words read before the machine said so", true)
	unread := ledgerSaying(day+2000, "words nobody read yet", false)
	since := func(l []source.TurnRecord) *float64 { at := l[11].EndedAt; return &at }
	agents := []FleetAgent{
		{ID: "told-unread", Name: "Unread", Harness: "claude", Phase: "offline", PhaseSince: since(unread), LastReply: toldUnread(unread[11].EndedAt)},
		{ID: "told-read", Name: "Read", Harness: "claude", Phase: "offline", PhaseSince: since(read), LastReply: toldRead(read[11].EndedAt)},
		{ID: "told-never", Name: "Never", Harness: "claude", Phase: "offline", PhaseSince: since(read), LastReply: toldNone()},
		{ID: "untold", Name: "Untold", Harness: "claude", Phase: "offline", PhaseSince: since(untold)},
	}
	return agents, &toldLedgers{asks: map[string][]int{}, ledger: map[string][]source.TurnRecord{
		"told-unread": unread, "told-read": read, "untold": untold,
	}}
}

// On every way in, a page that opens asks nothing of the agents at rest their machine told of: the
// unread one stands in the feed with its words and reads done on the bench, the others rest, and
// only a block that is drawn reads its round. In a room the owner's reads are not the member's:
// every reply stands there, the ones its owner read too, until the member's own Got it.
func TestAgentsAtRestToldByTheirMachineAreNotAskedOnEverySource(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		agents, ledgers := toldAgents()
		switch src := s.src.(type) {
		case *accountSource:
			s.src = toldOwn{src, ledgers}
		case remoteLike:
			s.src = toldFar{src, ledgers}
		default:
			t.Fatalf("the page reads a %T", s.src)
		}
		ws := s.openWorkspace()
		if ws == nil {
			t.Fatal("no workspace is open")
		}
		ws.Agents = append(slices.Clone(ws.Agents), agents...)
		sw.settle()

		agent := func(id string) FleetAgent {
			for _, a := range s.openWorkspace().Agents {
				if a.ID == id {
					return a
				}
			}
			t.Fatalf("no agent %q", id)
			return FleetAgent{}
		}
		lane := func(id string) string {
			lanes := s.chatStations(s.openWorkspace())
			has := func(list []FleetAgent) bool {
				return slices.ContainsFunc(list, func(a FleetAgent) bool { return a.ID == id })
			}
			switch {
			case has(lanes.feed):
				return "feed"
			case has(lanes.bench):
				return "bench"
			}
			return "nowhere"
		}
		// stands is where an agent is: its lane, the words its row on the bench says of it, and the
		// tails of its ledger that were asked for.
		type stands struct {
			id, lane, row string
			asks          []int
		}
		check := func(when string, wants []stands) {
			t.Helper()
			for _, c := range wants {
				if got := lane(c.id); got != c.lane {
					t.Errorf("%s: %s stands in the %s, want the %s", when, c.id, got, c.lane)
				}
				if _, ok := tt.Find(c.row); !ok {
					t.Errorf("%s: no %q on the bench: %q", when, c.row, tt.Texts())
				}
				if got := ledgers.asked(c.id); !slices.Equal(got, c.asks) {
					t.Errorf("%s: %s was asked for tails %v, want %v", when, c.id, got, c.asks)
				}
			}
		}
		round, rest := []int{slipTailRound}, []int{slipTailRest}
		if !sw.member() {
			check("as the page opens", []stands{
				{"told-unread", "feed", "Open Unread, done", round},
				{"told-read", "bench", "Open Read, resting", nil},
				{"told-never", "bench", "Open Never, resting", nil},
				{"untold", "bench", "Open Untold, resting", rest},
			})
		} else {
			check("as the room's page opens", []stands{
				{"told-unread", "feed", "Open Unread, done", round},
				{"told-read", "feed", "Open Read, done", round},
				{"told-never", "bench", "Open Never, resting", nil},
				{"untold", "feed", "Open Untold, done", []int{slipTailRest, slipTailRound}},
			})
		}
		if !tt.HasText("words nobody read yet") {
			t.Errorf("the unread reply's words are not on the page: %q", tt.Texts())
		}

		// The reply is read. On the owner's devices its machine says so, of a read made on any of
		// them: the block leaves with nothing asked. In a room the member's own Got it does it.
		if sw.member() {
			noUndo(t)
			s.chatGotIt(agent("told-unread"))
			s.chatGotIt(agent("told-read"))
		} else {
			open := s.openWorkspace()
			open.Agents = slices.Clone(open.Agents)
			for i := range open.Agents {
				if a := &open.Agents[i]; a.ID == "told-unread" {
					a.LastReply = toldRead(*a.LastReply.EndedAt)
				}
			}
		}
		sw.settle()
		ownersRead := []int(nil)
		if sw.member() {
			ownersRead = round // it stood in the member's feed, and drew its round there
		}
		check("read", []stands{
			{"told-unread", "bench", "Open Unread, resting", round},
			{"told-read", "bench", "Open Read, resting", ownersRead},
		})
		if tt.HasText("words nobody read yet") {
			t.Errorf("read, the reply's words are still on the page: %q", tt.Texts())
		}
		if sw.member() {
			// A page of the room that opens later holds no tail: the member's read stands by the
			// end the machine tells, and nothing is asked.
			delete(s.slips.hist, "told-unread")
			if s.slipUnreadOffline(agent("told-unread")) {
				t.Error("the member's read does not stand by the end the machine tells")
			}
			if got := ledgers.asked("told-unread"); !slices.Equal(got, round) {
				t.Errorf("a page opened later asked for tails %v of it", got)
			}
		}
	})
}
