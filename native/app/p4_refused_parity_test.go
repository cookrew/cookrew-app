package app

import (
	"encoding/json"
	"image"
	"path/filepath"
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

// TestP4PagePartsParity is zoom/page-parts.tsx · Page in a card's strip: Planner
// waits, and its card at the agents stop carries the note it was wired to as a
// small sheet (its corner turned, its title and first line, two rules, the
// note's coin), against parity/ref/p4-cardpages.png (ref-p4.mjs · cardpages);
// the same frame holds Counts in the workspace's head.
func TestP4PagePartsParity(t *testing.T) {
	s, settle := p2Store(t)
	s.card = "rr-planner"
	got := p4Draw(t, s, settle, "cardpages", image.Rect(395, 310, 759, 652))
	// And Counts (page-parts.tsx) in the workspace's head over the crew: ▭ 3 ▤ 1.
	counts := image.Rect(229, 181, 293, 201) // .zv-tot (229.4, 181.8) 62.9 × 18.8
	// Logged, not held: in its 63×19 two 11px SVG glyphs and two digits at Chrome's
	// sub-pixel x are most of what is inked, and MyGo rasterises SVG at 1× (as the
	// icons one by one, p4_icons_parity_test.go) — page-parts stays [~] on it.
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p4-cardpages.png"))
	if err != nil {
		t.Fatal(err)
	}
	m, o, _ := compare(p4Crop(got, counts), p4Crop(ref, counts))
	t.Logf("Counts (not yet held): mean %.2f, %.1f%% off", m, o*100)
}
