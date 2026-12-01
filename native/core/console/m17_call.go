package console

import (
	"context"
	"encoding/json"
)

// CallMachine is one call on another machine (use-remote-machine.ts · callRemote
// through machine-caller.ts): its door on the relay, with the key this console holds.
// Status 0 is nothing answered. It makes Reach a source.MachineCaller.
func (r *Reach) CallMachine(ctx context.Context, id, method, route string, body map[string]any) (int, json.RawMessage) {
	var raw []byte
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil
		}
		raw = b
	}
	a := r.c.Calls.Send(ctx, id, method, route, raw)
	return a.Status, a.Body
}
