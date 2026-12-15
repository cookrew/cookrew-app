package app

import (
	"context"
	"encoding/json"
)

// p4LaunchSource is the reference page's bridge with one card that cannot
// start: its launch check answers with parity/ref-fixture/p4-failure.json, the
// failure ref-p4.mjs · cardfailure gives Checker's registry entry.
type p4LaunchSource struct {
	p2DeskSource
	failure json.RawMessage
}

func (p p4LaunchSource) LaunchCheck(_ context.Context, id string) (json.RawMessage, error) {
	if id == "rr-checker" {
		return p.failure, nil
	}
	return json.RawMessage("null"), nil
}

func (p4LaunchSource) TrustFolder(context.Context, string) (json.RawMessage, error) {
	return json.RawMessage(`{"outcome":"trusted","failure":null}`), nil
}

// TestP4AgentFailureParity is the crew's card at the agents stop for an agent
// that cannot start (zoom/AgentFailure.tsx in the latest's place): Checker,
// off, its folder one Cookrew will not trust alone — why, Trust this folder,
// what to do, its last lines, cut to the card's four lines with more — against
// parity/ref/p4-cardfailure.png.
