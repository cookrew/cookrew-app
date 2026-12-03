//go:build !js && !windows

package daemon

// isolatedHere: on macOS and Linux, Isolated's own code is the system's.
func isolatedHere(string, string, int) (Options, bool, error) { return Options{}, false, nil }
