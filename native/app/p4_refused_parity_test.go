package app

import (
	"encoding/json"
	"image"
	"testing"
)

// TestP4TurnRefusedParity is the crew's card at the agents stop for an agent
// whose last turn the model service refused (zoom/TurnRefused.tsx, drawn by
// quick-reply.tsx · CardWords in the latest's place): Checker, its reply the
// service's error, against parity/ref/p4-cardrefused.png (ref-p4.mjs ·
// cardrefused, the same reply put in front of the page's listActivity).
func TestP4TurnRefusedParity(t *testing.T) {
	s, settle := p2Store(t)
	var a Activity
	raw := `{"terminalId":"rr-checker","phase":"replied","lines":[],"reply":` +
		`"API Error: 400 {\"error\":{\"message\":\"prompt is too long: 212034 tokens > 200000 maximum\"}}"}`
	if err := json.Unmarshal([]byte(raw), &a); err != nil {
		t.Fatal(err)
	}
	if prev, ok := s.Activity["rr-checker"]; ok {
		// The page keeps the rest of the entry (title, ask, turn count) and changes only these.
		prev.Phase, prev.Reply, prev.Lines = a.Phase, a.Reply, a.Lines
		a = prev
	}
	s.putActivity(a)
	s.card = "rr-checker"
	p4Draw(t, s, settle, "cardrefused", image.Rect(395, 410, 759, 752))
}
