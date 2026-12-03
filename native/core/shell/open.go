package shell

import (
	"errors"
	"fmt"
	"math"
	"net/url"
)

// THE DAEMON'S OPENER AND ITS STAY-AWAKE, WHERE IT HAS NEITHER (Windows).
// The Mac's daemon runs /usr/bin/open and caffeinate itself (electron-shim.ts);
// Windows has no such programs, so there the daemon asks the app, which has the
// system's own calls (ShellExecute, power requests) through MyGo.

// Opener opens what the daemon's shell.openExternal, openPath and
// showItemInFolder name. A Native without it refuses $shell:open.
type Opener interface {
	Open(op, target string) error
}

// KeepAwaker holds the daemon's powerSaveBlocker: one system request per id,
// with the display too or not, until the daemon lets it go. It must not block:
// events arrive on the link's reading goroutine.
type KeepAwaker interface {
	KeepAwake(id int, display, on bool)
}

// open answers $shell:open {op: external | path | reveal, target}.
func (b *Bridge) open(arg any) (any, error) {
	m, _ := arg.(map[string]any)
	op, target := str(m["op"]), str(m["target"])
	o, ok := b.Native.(Opener)
	switch {
	case !ok:
		return nil, errors.New("shell: this app opens nothing for the daemon")
	case target == "":
		return nil, errors.New("shell: nothing to open")
	case op != "external" && op != "path" && op != "reveal":
		return nil, fmt.Errorf("shell: no open op %q", op)
	case op == "external" && !isLink(target):
		// A path is openPath's: openExternal hands the system a link, never a program to run.
		return nil, fmt.Errorf("shell: %q is not a link", target)
	}
	if err := o.Open(op, target); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true}, nil
}

// isLink: a URL with a scheme of two letters or more (one is a Windows drive, as in C:\).
func isLink(s string) bool {
	u, err := url.Parse(s)
	return err == nil && len(u.Scheme) > 1
}

// keepAwake is the $shell:keep-awake event {id, display, on}.
func (b *Bridge) keepAwake(arg any) {
	m, _ := arg.(map[string]any)
	id, ok := m["id"].(float64)
	k, can := b.Native.(KeepAwaker)
	if !ok || !can || id < 1 || id != math.Trunc(id) || id > math.MaxInt32 {
		return
	}
	k.KeepAwake(int(id), m["display"] == true, m["on"] == true)
}
