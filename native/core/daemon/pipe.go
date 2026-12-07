//go:build !js

package daemon

import (
	"errors"

	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// narrowPipeAsk is the daemon's ask to have one of its named pipes made this
// user's alone (electron-shim.ts · narrowPipe): the CLI's pipe on Windows,
// which libuv creates with Windows' default security, readable by Everyone.
const narrowPipeAsk = "$shell:narrow-pipe"

// PipeAsk answers the daemon's narrow-pipe asks — only for a Cookrew CLI pipe
// this daemon itself serves (NarrowPipe) — and hands every other ask to next.
func (d *Daemon) PipeAsk(next ownerlink.AskFunc) ownerlink.AskFunc {
	return func(channel string, args []any) (any, error) {
		if channel != narrowPipeAsk {
			if next == nil {
				return nil, errors.New("daemon: nothing answers " + channel)
			}
			return next(channel, args)
		}
		var name string
		if len(args) > 0 {
			if m, ok := args[0].(map[string]any); ok {
				name, _ = m["name"].(string)
			}
		}
		if err := NarrowPipe(name, d.Pid()); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	}
}
