package source

import (
	"context"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// THE PAGE REPLICA'S LINE (prototype, P2 2026-12-02): the card's copy socket on
// the Mac, `/api/browser/<id>/replica` — beside the live view's `/stream`, and
// dialled the same way (bridge_line.go: the relay's socket bridge, numbered
// POSTs up). Additive: the cast path is unchanged.

// replicaSocketPath is the copy's socket, as the renderer asks for it
// (replica-wire.ts · replicaSocketPath, plain encoding, no tile tells).
func replicaSocketPath(browserID string) string {
	return "/api/browser/" + url.PathEscape(browserID) + "/replica"
}

// openBridgeAt is openBridge for any socket path.
func openBridgeAt(c *api.Client, path string, h CastHandlers) *bridgeLine {
	ctx, cancel := context.WithCancel(context.Background())
	b := &bridgeLine{api: c, h: h, ctx: ctx, end: cancel, nextSeq: 1, lossHeard: -1, posts: map[*int]context.CancelFunc{}}
	b.mu.Lock()
	b.listen("/api/socket-bridge?path=" + url.QueryEscape(path) + "&v=2")
	b.unlock()
	return b
}

// OpenReplica opens the copy's line for a browser card.
func (r *Remote) OpenReplica(browserID string, h CastHandlers) CastLine {
	return openBridgeAt(r.API, replicaSocketPath(browserID), h)
}

// ReplicaLines is a source that can open a card's copy line (the console's
// Remote; a desktop shows the copy in a web view instead).
type ReplicaLines interface {
	OpenReplica(browserID string, h CastHandlers) CastLine
}
