package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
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
func TestP4AgentFailureParity(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "p4-failure.json"))
	if err != nil {
		t.Fatal(err)
	}
	s, settle := p2Store(t)
	s.src = p4LaunchSource{s.src.(p2DeskSource), raw}
	// The registry's fail() takes the card out of running: offline in the fleet.
	ws := s.frontWorkspace()
	for i := range ws.Agents {
		if ws.Agents[i].ID == "rr-checker" {
			ws.Agents[i].Phase = "offline"
		}
	}
	s.card = "rr-checker"
	p4Draw(t, s, settle, "cardfailure", image.Rect(395, 410, 759, 752))
}
