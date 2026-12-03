//go:build !js && !windows

package daemon

import "errors"

// NarrowPipe: there are no named pipes here (the CLI is a Unix socket).
func NarrowPipe(string, int) error { return errors.New("daemon: there are no named pipes here") }
