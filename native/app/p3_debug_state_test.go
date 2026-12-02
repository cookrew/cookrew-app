package app

import "testing"

// What the release smoke reads of the window: the crash panel, the machine not
// read (and why), the first run, or the app.
func TestDebugStateScreens(t *testing.T) {
	s := &Store{}
	if d := s.DebugState(); d.Screen != "loading" {
		t.Fatalf("nothing read: %+v", d)
	}
	s.Err = "cookrewd is not built"
	if d := s.DebugState(); d.Screen != "error" || d.Error != "cookrewd is not built" {
		t.Fatalf("error: %+v", d)
	}
	s.first = &firstRun{stage: "preflight"}
	if d := s.DebugState(); d.Screen != "first-run" {
		t.Fatalf("first run: %+v", d)
	}
	s.shell.crash = &crashState{message: "boom"}
	if d := s.DebugState(); d.Screen != "crash" || d.Error != "boom" {
		t.Fatalf("crash: %+v", d)
	}
	s2 := p3Store(t, StopWorkspaces)
	if d := s2.DebugState(); d.Screen != "app" || d.Machines == 0 {
		t.Fatalf("the app: %+v", d)
	}
}
