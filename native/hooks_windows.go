//go:build windows

package main

import (
	"fmt"
	"log"
	"os"

	"golang.org/x/sys/windows"
)

// hookTrigger is how a hook is set off from outside (sandboxHooks). Windows has no
// SIGUSR1 or SIGUSR2, so each hook is a named auto-reset event in this session,
// named for the process like the signal was addressed to it:
//
//	Local\cookrew-shot-<pid>    a picture of the window (SIGUSR1)
//	Local\cookrew-drive-<pid>   run drive.txt (SIGUSR2)
//
// From PowerShell: [Threading.EventWaitHandle]::OpenExisting("Local\cookrew-shot-$pid").Set()
func hookTrigger(h hook) <-chan struct{} {
	out := make(chan struct{}, 1)
	name := fmt.Sprintf(`Local\cookrew-%s-%d`, map[hook]string{hookShot: "shot", hookDrive: "drive"}[h], os.Getpid())
	wname, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return out
	}
	ev, err := windows.CreateEvent(nil, 0, 0, wname)
	if err != nil {
		log.Printf("cookrew: no %s hook: %v", name, err)
		return out
	}
	go func() {
		for {
			if _, err := windows.WaitForSingleObject(ev, windows.INFINITE); err != nil {
				return
			}
			select {
			case out <- struct{}{}:
			default: // one is waiting already, as signals coalesce
			}
		}
	}()
	return out
}
