package source

import "context"

// PeerLinesPort opens the daemon's port for the direct lines to the account's other
// computers (src/main/peer-lines.ts; the app's end is core/console · PeerLines).
//
//	owner -> daemon   invoke peer-lines:ready []        -> true, once its handlers stand
//	                  send   peer-lines:open [nonce]
//	daemon -> owner   $port:open [id, "peer-lines:port", {nonce}], then messages both ways
//
// handle runs where the link is read, so it must not wait. An error is a daemon
// without such lines: its sessions stay on the relay.
func (o *Owner) PeerLinesPort(ctx context.Context, handle func(map[string]any), closed func()) (send func(map[string]any), err error) {
	if _, err := o.Link.Invoke(ctx, "peer-lines:ready"); err != nil {
		return nil, err
	}
	line := o.openPort(CastHandlers{OnMessage: handle, OnClose: closed}, func(n string) error { return o.Link.Send("peer-lines:open", n) })
	return line.Send, nil
}
