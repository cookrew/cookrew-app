package app

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// countingReadSource counts every read written to the sandbox.
type countingReadSource struct {
	*accountSource
	writes atomic.Int32
}

func (r *countingReadSource) TurnSeen(context.Context, string) error { r.writes.Add(1); return nil }
func (r *countingReadSource) ReplySeen(context.Context, string, source.TurnRecord) error {
	r.writes.Add(1)
	return nil
}
func (*countingReadSource) HitlCutoff(context.Context) (float64, error)           { return 0, nil }
func (*countingReadSource) HitlMarks(context.Context, []map[string]any) error     { return nil }
func (*countingReadSource) ReadHitlBook(context.Context) (json.RawMessage, error) { return nil, nil }

func memberReadStore(t *testing.T, src source.Source, a FleetAgent, reply source.TurnRecord, kept keptKV) *Store {
	t.Helper()
	s, _ := chatSyncStore(t, src, a)
	s.member = &roomMember{owner: "anvztor", reads: newMemberReads(kept, "anvztor", "sbx1")}
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{reply}}}
	return s
}

// Owner 12-20: in a sandbox room each member reads for themselves. The owner's read does not hide
// the reply from a member, a member's Got it writes nothing to the sandbox, and it stays read on
// the member's device after the app comes back.
func TestMemberReadsAreTheirOwn(t *testing.T) {
	at, seen := 20.0, 25.0
	ownerRead := source.TurnRecord{Prompt: "go", Reply: "an answer", UUID: "u1", StartedAt: 15, EndedAt: 20, Final: true, SeenAt: &seen}
	a := FleetAgent{ID: "agent", Phase: "replied", PhaseSince: &at}
	src := &countingReadSource{accountSource: &accountSource{}}
	kept := &console.MemKV{}

	s := memberReadStore(t, src, a, ownerRead, kept)
	if !s.chatUnread(a) {
		t.Fatal("the owner's read hid the reply from a member")
	}
	s.chatMarkRead(a)
	if s.chatUnread(a) {
		t.Fatal("a member's Got it did not clear the reply")
	}
	if n := src.writes.Load(); n != 0 {
		t.Fatalf("a member's read was written to the sandbox %d times", n)
	}
	if raw, ok := kept.Get(memberReadsPrefix + "anvztor/sbx1"); !ok || raw == "" {
		t.Fatal("the member's read was not kept on their device")
	}

	// The app comes back: a fresh store on the same device keeps the read, in a later phase too.
	again := memberReadStore(t, src, a, ownerRead, kept)
	if again.chatUnread(a) {
		t.Fatal("the member's read came back unread after a restart")
	}
	if !again.turnSeen(a, ownerRead) {
		t.Fatal("the member's kept read did not cover the reply it read")
	}

	// A newer reply is unread for the member again.
	later := 40.0
	next := source.TurnRecord{Prompt: "more", Reply: "a second answer", UUID: "u2", StartedAt: 30, EndedAt: 40, Final: true}
	b := FleetAgent{ID: "agent", Phase: "replied", PhaseSince: &later}
	fresh := memberReadStore(t, src, b, next, kept)
	if !fresh.chatUnread(b) {
		t.Fatal("an old read hid a newer reply from the member")
	}

	// Another room keeps its own reads.
	other, _ := chatSyncStore(t, src, a)
	other.member = &roomMember{owner: "anvztor", reads: newMemberReads(kept, "anvztor", "sbx2")}
	other.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{ownerRead}}}
	if !other.chatUnread(a) {
		t.Fatal("a read in one room cleared the reply in another")
	}
}

// The owner's own app still reads the sandbox's ledger.
func TestOwnerReadsTheLedger(t *testing.T) {
	at, seen := 20.0, 25.0
	read := source.TurnRecord{Prompt: "go", Reply: "an answer", UUID: "u1", StartedAt: 15, EndedAt: 20, Final: true, SeenAt: &seen}
	a := FleetAgent{ID: "agent", Phase: "replied", PhaseSince: &at}
	s, _ := chatSyncStore(t, &countingReadSource{accountSource: &accountSource{}}, a)
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{read}}}
	if s.chatUnread(a) {
		t.Fatal("the owner's ledger read was ignored")
	}
}
