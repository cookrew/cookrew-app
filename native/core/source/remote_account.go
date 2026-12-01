package source

import (
	"context"
	"encoding/json"
)

// AccountReach is the account's other machines as the console reaches them
// (core/console: the registry's list with its session, each machine through
// its door on the relay, sealed when this browser holds its connect code).
type AccountReach interface {
	// AccountMachines is an AccountMachines answer: {ok, machines} or {ok: false, reason}.
	AccountMachines(ctx context.Context) (json.RawMessage, error)
	FleetOf(ctx context.Context, machineID string) (json.RawMessage, error)
	GaugesOf(ctx context.Context, machineID string) (json.RawMessage, error)
}
