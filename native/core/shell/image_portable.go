//go:build !darwin || ios || !cgo

package shell

// systemFit has no system codec to ask here: every frame is fitted in Go.
func systemFit([]byte, Fit) ([]byte, int, int, bool) { return nil, 0, 0, false }
