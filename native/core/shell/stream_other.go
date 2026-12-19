//go:build !darwin || ios || !cgo

package shell

// No system stream of the screen here yet: the daemon's own capture stands
// (screencapture on a Mac without cgo, the app's own grab on Windows).
func openScreenStream(StreamRequest) (screenStream, error) {
	return nil, unavailable("no screen stream on this system")
}

func streamPossible() bool { return false }
