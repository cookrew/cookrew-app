package api

import "context"

// Stream holds one event stream at path open until it ends, ctx ends or it
// fails, with no reconnecting: a caller that must not open a second session
// by redialling on its own (the socket bridge, renderer rtc-plane.ts ·
// openBridgedSocket) answers every end itself. opened is called once the
// answer's headers say 2xx.
func (c *Client) Stream(ctx context.Context, path string, emit func(Event), opened func()) error {
	if opened == nil {
		opened = func() {}
	}
	return c.streamOnce(ctx, path, emit, opened, nil, 0, nil, nil)
}
