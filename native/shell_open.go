//go:build !js

package main

import (
	"fmt"
	"sync"

	"github.com/egoist/mygo"
)

// THE DAEMON'S OPENER AND ITS STAY-AWAKE ON WINDOWS (core/shell · Opener,
// KeepAwaker). The Mac's daemon runs /usr/bin/open and caffeinate itself and
// never asks these (electron-shim.ts); Windows has neither, so its daemon asks
// the app, which has the system's own calls through MyGo: ShellExecute for
// opening, power requests (listed by `powercfg /requests`) for staying awake.

// The system's calls; the tests put stand-ins here.
var (
	shellOpenExternal = mygo.Shell.OpenExternal
	shellOpenPath     = mygo.Shell.OpenPath
	shellReveal       = mygo.Shell.ShowItemInFolder
	keepAwakeFor      = mygo.Power.KeepAwake
)

// keepAwakeReason is what Windows lists as keeping the computer awake.
const keepAwakeReason = "Cookrew keeps this computer awake while its agents or a remote session need it"

// Open is shell.openExternal ("external": a web or mail link), openPath ("path":
// a folder or a document, a file: link's included) and showItemInFolder
// ("reveal"); the Bridge has checked each before it gets here (core/shell · open.go).
func (n *nShell) Open(op, target string) error {
	switch op {
	case "external":
		return shellOpenExternal(target)
	case "path":
		return shellOpenPath(target)
	case "reveal":
		shellReveal(target)
		return nil
	}
	return fmt.Errorf("no open op %q", op)
}

// awake is the requests held for the daemon's powerSaveBlocker, by its id. The
// calls run in order on a goroutine of their own: the event arrives on the
// owner link's reading goroutine, and MyGo's calls wait for the main thread.
var awake struct {
	mu    sync.Mutex
	held  map[int]func()
	queue chan func()
}

func awakeDo(fn func()) {
	awake.mu.Lock()
	if awake.queue == nil {
		awake.queue = make(chan func(), 64)
		go func(q chan func()) {
			for fn := range q {
				fn()
			}
		}(awake.queue)
	}
	q := awake.queue
	awake.mu.Unlock()
	q <- fn
}

// KeepAwake holds one request per id (the display too for prevent-display-sleep),
// or lets it go.
func (n *nShell) KeepAwake(id int, display, on bool) {
	awakeDo(func() {
		awake.mu.Lock()
		release := awake.held[id]
		delete(awake.held, id)
		awake.mu.Unlock()
		if release != nil {
			release()
		}
		if !on {
			return
		}
		if release := keepAwakeFor(keepAwakeReason, display); release != nil {
			awake.mu.Lock()
			if awake.held == nil {
				awake.held = map[int]func(){}
			}
			awake.held[id] = release
			awake.mu.Unlock()
		}
	})
}

// releaseAwake lets every request go: the daemon that asked has ended.
func releaseAwake() {
	awakeDo(func() {
		awake.mu.Lock()
		held := awake.held
		awake.held = nil
		awake.mu.Unlock()
		for _, release := range held {
			release()
		}
	})
}
