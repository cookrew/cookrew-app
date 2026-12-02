package console

import (
	"context"
	"encoding/json"
	"errors"
)

// errNothing is a machine that answered nothing (or could not be asked): the view keeps what it had.
var errNothing = errors.New("console: the machine answered nothing")

// Reach is the account's other machines from inside one machine (use-zoom-fleet.ts
// on the console): the registry's list, the one in scope marked as this one, each
// other read through its own door on the relay. It is source.AccountReach.
type Reach struct {
	c       *Console
	current string
}

// ReachFrom is the reach of the machine in scope.
func (c *Console) ReachFrom(machineID string) *Reach { return &Reach{c, machineID} }

func (r *Reach) AccountMachines(ctx context.Context) (json.RawMessage, error) {
	if r.c.Session.Fresh(ctx) == "" {
		return json.Marshal(AccountAnswer{Reason: "signed-out"})
	}
	// The Devices list asks every minute: the zoom takes its answer when it is recent.
	return json.Marshal(r.c.Accounts.Read(ctx, r.current, ZoomAccountMaxAge))
}

func (r *Reach) FleetOf(ctx context.Context, id string) (json.RawMessage, error) {
	if raw := r.c.Calls.FleetOf(ctx, id); raw != nil {
		return raw, nil
	}
	return nil, errNothing
}

func (r *Reach) GaugesOf(ctx context.Context, id string) (json.RawMessage, error) {
	if raw := r.c.Calls.GaugesOf(ctx, id); raw != nil {
		return raw, nil
	}
	return nil, errNothing
}
