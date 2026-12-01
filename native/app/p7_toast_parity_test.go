package app

import (
	"image"
	"testing"
	"time"
)

// EventToast.tsx: the events ref-p7-shots.mjs · events fires (change them
// together) — a recruit in another workspace, a burst of three kills, a connection.
func TestP7ParityEventToasts(t *testing.T) {
	s := p7Desk(t)
	detail := "Planner → Reviewer"
	now := time.Now().UnixMilli()
	for _, e := range []cookrewEvent{
		{Type: "terminal.recruited", EntityID: "w2", EntityName: "Writer", WorkspaceID: "demo-ws-1796031256500-1", WorkspaceName: "Docs Site"},
		{Type: "terminal.killed", EntityID: "k1", EntityName: "Scout", WorkspaceID: "demo-ws", WorkspaceName: "Release Room"},
		{Type: "terminal.killed", EntityID: "k2", EntityName: "Scout 2", WorkspaceID: "demo-ws", WorkspaceName: "Release Room"},
		{Type: "terminal.killed", EntityID: "k3", EntityName: "Scout 3", WorkspaceID: "demo-ws", WorkspaceName: "Release Room"},
		{Type: "connection.made", EntityID: "c1", EntityName: "Planner", WorkspaceID: "demo-ws", WorkspaceName: "Release Room", Details: &detail},
	} {
		s.addEventToast(e, now)
	}
	p7Shot(t, "event-toasts", s, image.Rect(856, 52, 1172, 244), 4.5, .06) // the layer, its lift included
}

// The one calm message after a create (workspace-arrival.ts · announce).
func TestP7ParityEventAnnounce(t *testing.T) {
	s := p7Desk(t)
	s.announce("Ops is ready", "Press ＋ and describe the first task. Agents work in its folder.", time.Now().UnixMilli())
	p7Shot(t, "event-announce", s, image.Rect(856, 52, 1172, 140), 4.5, .06)
}

// Making a workspace here: the burst it sets off is held, one message said instead;
// a refused create holds nothing.
func TestP7ArrivalHoldsTheBurst(t *testing.T) {
	s := p7Desk(t)
	now := time.Now().UnixMilli()
	s.beginArrival(now)
	for _, typ := range []string{"workspace.created", "workspace.switched", "terminal.created", "terminal.recruited"} {
		s.addEventToast(cookrewEvent{Type: typ, EntityName: "Ops", WorkspaceID: "ops", WorkspaceName: "Ops"}, now+100)
	}
	if n := len(s.shell.toasts); n != 0 {
		t.Fatalf("held burst still toasted: %d", n)
	}
	s.addEventToast(cookrewEvent{Type: "terminal.killed", EntityName: "Scout", WorkspaceID: "demo-ws", WorkspaceName: "Release Room"}, now+100)
	if n := len(s.shell.toasts); n != 1 {
		t.Fatalf("an event outside the burst was held: %d", n)
	}
	s.addEventToast(cookrewEvent{Type: "workspace.switched", EntityName: "Docs", WorkspaceID: "d", WorkspaceName: "Docs"}, now+arrivalHoldMS+1)
	if n := len(s.shell.toasts); n != 2 {
		t.Fatalf("the hold outlived its four seconds: %d", n)
	}
	s.beginArrival(now)
	s.endArrival()
	s.addEventToast(cookrewEvent{Type: "workspace.created", EntityName: "X", WorkspaceID: "x", WorkspaceName: "X"}, now+100)
	if n := len(s.shell.toasts); n != 3 {
		t.Fatalf("a refused create still held: %d", n)
	}
	s.announce("Ops is ready", "", now)
	if s.shell.toasts[0].typ != announcedType || toastLine(s.shell.toasts[0]) != "Ops is ready" {
		t.Fatalf("announcement: %+v", s.shell.toasts[0])
	}
	// It lingers twelve seconds where an event's toast goes at five.
	s.ageToasts(now + 6000)
	if s.shell.toasts[0].typ != announcedType {
		t.Fatal("the announcement left with the events")
	}
}
