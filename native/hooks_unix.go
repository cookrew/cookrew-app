//go:build !js && !windows

package main

import (
	"os"
	"os/signal"
	"syscall"
)

// hookTrigger is how a hook is set off from outside (sandboxHooks): SIGUSR1 takes
// a picture, SIGUSR2 runs drive.txt.
func hookTrigger(h hook) <-chan struct{} {
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, map[hook]os.Signal{hookShot: syscall.SIGUSR1, hookDrive: syscall.SIGUSR2}[h])
	out := make(chan struct{}, 1)
	go func() {
		for range sig {
			out <- struct{}{}
		}
	}()
	return out
}
