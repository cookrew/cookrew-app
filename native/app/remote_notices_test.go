package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

func remoteAgentEntry(id, sig string) remoteEntry {
	return remoteEntry{"remote:m2:" + id, sig, source.RemoteNotice{Kind: "reply", ID: id, MachineID: "m2"}}
}

func TestAnotherMachinesEntriesAreToldAsTheyComeIn(t *testing.T) {
	now := time.Unix(1000, 0)
	read := []string{"agent m2", "item m2"}
	page := remoteEntry{"remote:m2:i", "in", source.RemoteNotice{Kind: "artifact", ID: "i", MachineID: "m2"}}
	step := func(was remoteNotices, read []string, entries ...remoteEntry) (remoteNotices, int, int) {
		next, tell, over := remoteNoticeStep(was, entries, read, now)
		return next, len(tell), len(over)
	}
	s, tell, over := step(remoteNotices{}, read, remoteAgentEntry("a", "reply 3"))
	if tell != 0 || over != 0 {
		t.Fatalf("the first sight told %d, settled %d", tell, over)
	}
	if s, tell, _ = step(s, read, remoteAgentEntry("a", "reply 3"), remoteAgentEntry("b", "reply 1"), page); tell != 2 {
		t.Fatalf("a reply and a page: told %d", tell)
	}
	if s, tell, _ = step(s, read, remoteAgentEntry("a", "reply 4"), remoteAgentEntry("b", "reply 1"), page); tell != 1 {
		t.Fatalf("its next reply: told %d", tell)
	}
	// A read that failed takes nothing down, and forgets nothing.
	if s, tell, over = step(s, nil); tell != 0 || over != 0 {
		t.Fatalf("a failed read told %d, settled %d", tell, over)
	}
	if s, tell, over = step(s, read, remoteAgentEntry("a", "reply 4")); tell != 0 || over != 2 {
		t.Fatalf("b read and the page seen: told %d, settled %d", tell, over)
	}
	// Gone a while: its entries go, and its return is a first sight.
	now = now.Add(remoteGoneAfter)
	if s, _, over = step(s, nil); over != 1 {
		t.Fatalf("gone: settled %d", over)
	}
	if _, tell, _ = step(s, read, remoteAgentEntry("a", "reply 9")); tell != 0 {
		t.Fatalf("its return told %d", tell)
	}
}

func TestAPressedNotificationOpensItsAgent(t *testing.T) {
	s, _, cancel := slipsStore(t)
	defer cancel()
	a := chatAgentNamed(t, s, "Checker")
	to, _ := json.Marshal(map[string]string{"kind": "agent", "id": a.ID, "workspaceId": s.frontWorkspace().ID})
	s.openFromNote(to)
	if s.full != a.ID {
		t.Fatalf("full view %q, want %q", s.full, a.ID)
	}
}
