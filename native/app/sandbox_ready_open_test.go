package app

import "testing"

func readyOrder(id, device string) sandboxOrder {
	return sandboxOrder{ID: id, Name: "Sandbox 1", State: "ready", DeviceID: &device}
}

// The sandbox this app ordered opens once when it is ready, if the person is where they were.
func TestReadySandboxOpensOnce(t *testing.T) {
	var opened []string
	s := &Store{Clouds: &startingClouds{}, OpenMachine: func(id string) { opened = append(opened, id) }}
	p, _ := s.sandboxes()
	s.awaitSandbox(p, &sandboxOrder{ID: "o1", State: "queued"})
	s.setOrders(p, []sandboxOrder{{ID: "o1", State: "starting"}})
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
	s.awaitSandbox(p, &sandboxOrder{ID: "o1", State: "queued"})
	s.item = "some-note" // went on to something else while it started
	s.setOrders(p, []sandboxOrder{readyOrder("o1", "dev-1")})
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
	s.awaitSandbox(p, &sandboxOrder{ID: "o1"})
	s.setOrders(p, []sandboxOrder{readyOrder("old", "dev-0"), {ID: "o1", State: "failed"}})
	s.setOrders(p, []sandboxOrder{readyOrder("old", "dev-0"), readyOrder("o1", "dev-1")})
	if len(opened) != 0 || p.ready != nil {
		t.Fatalf("opened %v / noted %+v for orders not awaited", opened, p.ready)
	}
}
