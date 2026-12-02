package app

// DebugState is what the window shows, for the release smoke: the publish
// profile asks the installed app, over its loopback-only /debug/state
// (native/debug_state.go), whether the owner would see Cookrew or a broken
// window. The Electron build answered the same question over CDP by reading
// the DOM (.crash-panel[role=alert], or a blank body).
type DebugState struct {
	// Screen is one of crash (ErrorBoundary's panel), error (the machine
	// could not be read: s.Err in place of the stage), loading (nothing read
	// yet), first-run, or app.
	Screen string `json:"screen,omitempty"`
	// Error is the crash's message or s.Err, when there is one.
	Error string `json:"error,omitempty"`
	// Machines is how many machines the window knows (this one included).
	Machines int `json:"machines"`
}

// DebugState reads the store. Call it on the window's own goroutine (Update).
func (s *Store) DebugState() DebugState {
	d := DebugState{Machines: len(s.Machines)}
	switch {
	case s.shell.crash != nil:
		d.Screen, d.Error = "crash", s.shell.crash.message
	case s.firstShowing():
		d.Screen = "first-run"
	case len(s.Machines) == 0 || s.localMachine() == nil || s.localMachine().Snapshot == nil:
		d.Screen = "loading"
		if s.Err != "" {
			d.Screen, d.Error = "error", s.Err
		}
	default:
		d.Screen = "app"
	}
	return d
}
