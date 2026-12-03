//go:build !js && !windows

package daemon

import "syscall"

// processAlive says whether the process pid still runs (signal 0 asks, sends nothing).
func processAlive(pid int) bool { return syscall.Kill(pid, 0) == nil }
