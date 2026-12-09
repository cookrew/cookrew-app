package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// A PHONE'S BACK STEPS OUT A LEVEL (owner 12-09, S24: Back from an agent's full view left the
// app): the agent in full, then the stop above, to the Devices stop, where it is the system's.
func TestAPhonesBackStepsOutALevel(t *testing.T) {
	was := phoneOS
	phoneOS = true
	defer func() { phoneOS = was }()
	s, settle := p6Store(t, StopAgents)
	ws := s.openWorkspace()
	if ws == nil || len(ws.Agents) == 0 {
		t.Fatal("no crew in the fixture")
	}
	s.openFull(ws.Agents[0].ID)
	tt := ui.NewTester(s.View, 390, 844)
	frame := func() { tt.Frame(); settle(); tt.Frame() }
	frame()
	back := func(want string, ok func() bool) {
		t.Helper()
		tt.Key(0, ui.KeyBack)
		frame()
		if !ok() {
			t.Fatalf("Back did not reach %s (stop %v, full %q)", want, s.stop, s.full)
		}
	}
	back("the crew", func() bool { return s.full == "" && s.stop == StopAgents })
	back("the workspaces", func() bool { return s.stop == StopWorkspaces })
	back("the devices", func() bool { return s.stop == StopDevices })
	tt.Key(0, ui.KeyBack)
	frame()
	if s.stop != StopDevices {
		t.Fatalf("Back at the top went to %v", s.stop)
	}
}

// With the Send-to list up, a phone's Back closes the list and nothing under it.
func TestAPhonesBackClosesTheSendToListFirst(t *testing.T) {
	was := phoneOS
	phoneOS = true
	defer func() { phoneOS = was }()
	s, settle := p6Store(t, StopAgents)
	ws := s.openWorkspace()
	if ws == nil || len(ws.Agents) == 0 {
		t.Fatal("no crew in the fixture")
	}
	s.openFull(ws.Agents[0].ID)
	s.pr.open, s.pr.who = true, true
	tt := ui.NewTester(s.View, 390, 844)
	tt.Frame()
	settle()
	tt.Frame()
	tt.Key(0, ui.KeyBack)
	tt.Frame()
	if s.pr.who {
		t.Fatal("Back left the Send-to list up")
	}
	if s.full == "" {
		t.Fatal("Back closed the full view along with the list")
	}
}
