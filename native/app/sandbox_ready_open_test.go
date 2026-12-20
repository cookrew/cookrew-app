package app

import (
	"context"
	"testing"
	"time"
)

func readyOrder(id, device string) sandboxOrder {
	return sandboxOrder{ID: id, Name: "Sandbox 1", State: "ready", DeviceID: &device}
}

// The sandbox this app ordered opens once when it is ready, if the person is where they were.
func TestReadySandboxOpensOnce(t *testing.T) {
	var opened []string
	s := &Store{Clouds: &startingClouds{}, OpenMachine: func(id string) { opened = append(opened, id) }}
	p, _ := s.sandboxes()
	s.accountArrive = make(chan string, 4)
	s.awaitSandbox(p, &sandboxOrder{ID: "o1", State: "queued"}, s.focusMark())
	joined := readyOrder("o1", "dev-1")
	joined.State = "joined"
	s.setOrders(p, []sandboxOrder{joined})
	s.setOrders(p, []sandboxOrder{joined})
	if len(s.accountArrive) != 0 {
		t.Fatal("a joining sandbox should not enter the ready discovery loop")
	}
	if len(opened) != 0 {
		t.Fatalf("opened %v before ready", opened)
	}
	s.setOrders(p, []sandboxOrder{readyOrder("o1", "dev-1")})
	s.setOrders(p, []sandboxOrder{readyOrder("o1", "dev-1")})
	if len(opened) != 1 || opened[0] != "dev-1" {
		t.Fatalf("opened %v, want dev-1 once", opened)
	}
	if p.ready != nil || p.awaiting != nil {
		t.Fatal("an opened sandbox left a note or a wait behind")
	}
}

// One the person moved away from is not opened: it is noted, and its line says ready.
func TestReadySandboxNotesWhenMovedOn(t *testing.T) {
	var opened []string
	s := &Store{Clouds: &startingClouds{}, OpenMachine: func(id string) { opened = append(opened, id) }}
	p, _ := s.sandboxes()
	mark := s.focusMark()
	s.full = "another-agent" // moved while the order response was in flight
	order := readyOrder("o1", "dev-1")
	s.setOrders(p, []sandboxOrder{order})
	s.awaitSandbox(p, &order, mark)
	if len(opened) != 0 {
		t.Fatalf("took the focus: opened %v", opened)
	}
	if p.ready == nil || p.ready.deviceID != "dev-1" || !s.sandboxReadyFor(&Machine{ID: "dev-1"}) {
		t.Fatalf("no ready note for dev-1: %+v", p.ready)
	}
	s.openReadySandbox(p.ready.deviceID, p.ready.name)
	if len(opened) != 1 || p.ready != nil {
		t.Fatalf("the note's press: opened %v, note %+v", opened, p.ready)
	}
}

// Orders this app did not just place, and one that failed, open nothing.
func TestReadySandboxOnlyTheOneOrdered(t *testing.T) {
	var opened []string
	s := &Store{Clouds: &startingClouds{}, OpenMachine: func(id string) { opened = append(opened, id) }}
	p, _ := s.sandboxes()
	s.setOrders(p, []sandboxOrder{readyOrder("old", "dev-0")})
	s.awaitSandbox(p, &sandboxOrder{ID: "o1"}, s.focusMark())
	s.setOrders(p, []sandboxOrder{readyOrder("old", "dev-0"), {ID: "o1", State: "failed"}})
	s.setOrders(p, []sandboxOrder{readyOrder("old", "dev-0"), readyOrder("o1", "dev-1")})
	if len(opened) != 0 || p.ready != nil {
		t.Fatalf("opened %v / noted %+v for orders not awaited", opened, p.ready)
	}
}

type sandboxWarmGuest struct {
	guestDesk
	askedID chan string
}

func (g *sandboxWarmGuest) GuestBoot(ctx context.Context, id string) (string, error) {
	g.askedID <- id
	<-ctx.Done()
	return "", ctx.Err()
}

func TestJoinedSandboxWarmsOutsideDiscovery(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	guest := &sandboxWarmGuest{askedID: make(chan string, 2)}
	s := &Store{ctx: ctx, src: guest, Clouds: &startingClouds{}, accountArrive: make(chan string, 1)}
	p, _ := s.sandboxes()
	joined := readyOrder("joining", "warming-device")
	joined.State = "joined"
	s.setOrders(p, []sandboxOrder{joined})
	select {
	case got := <-guest.askedID:
		if got != "warming-device" {
			t.Fatalf("primed %q", got)
		}
	case <-time.After(time.Second):
		t.Fatal("no guest warm-up")
	}
	s.setOrders(p, []sandboxOrder{joined, readyOrder("ready", "ready-device")})
	if len(s.accountArrive) != 1 || <-s.accountArrive != "ready-device" || s.p6.guest != nil {
		t.Fatal("a warming sandbox must not queue ahead of ready discovery or open a visit")
	}
}
