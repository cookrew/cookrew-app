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

// AT FOUR COLUMNS ON A PHONE NO NAME RUNS INTO THE NEXT (owner 12-09, S24: "Sandbox Device" and
// "Sous Model本地模型" overlapped).
func TestCrewNamesStayInTheirColumns(t *testing.T) {
	s, settle := p6Store(t, StopAgents)
	ws := s.openWorkspace()
	if ws == nil || len(ws.Agents) < 2 {
		t.Fatal("no crew in the fixture")
	}
	s.crewCols = 4
	tt := ui.NewTester(s.View, 384, 820)
	tt.Frame()
	settle()
	tt.Frame()
	// Two faces side by side in a row: the first whose next stands at the same height.
	var left, right int = -1, -1
	for i := range ws.Agents {
		ri, _ := tt.Find(ws.Agents[i].Name)
		for j := range ws.Agents {
			rj, _ := tt.Find(ws.Agents[j].Name)
			if i != j && ri.Y == rj.Y && rj.X > ri.X && (right < 0 || rj.X < mustFind(tt, ws.Agents[right].Name).X) && left < 0 {
				left, right = i, j
			}
		}
		if left >= 0 {
			break
		}
	}
	if left < 0 {
		t.Skip("no two faces side by side in the fixture's crew")
	}
	ws.Agents[left].Name = "Sous Model本地模型 and a long tail"
	ws.Agents[right].Name = "Sandbox Device with a long name"
	tt.Frame()
	settle()
	tt.Frame()
	var boxes []ui.Rect
	for _, a := range []FleetAgent{ws.Agents[left], ws.Agents[right]} {
		r, ok := tt.Find(a.Name)
		if !ok {
			t.Fatalf("%q not drawn: %q", a.Name, tt.Texts())
		}
		boxes = append(boxes, r)
	}
	a, b := boxes[0], boxes[1]
	if a.Y < b.Y+b.H && b.Y < a.Y+a.H && a.X < b.X+b.W && b.X < a.X+a.W {
		t.Fatalf("the names overlap: %v and %v", a, b)
	}
}

func mustFind(tt *ui.Tester, s string) ui.Rect { r, _ := tt.Find(s); return r }
