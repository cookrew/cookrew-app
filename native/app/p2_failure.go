package app

import (
	"context"
	"encoding/json"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// An agent that cannot start, in full (TerminalOverlay.tsx · chat-failure):
// AgentFailure on a card floating 12 under the body's top, centred, 560 wide
// at most (16 in from each side), in any look; its record says no "No
// conversation yet" under it. transcript-paper.css · .lod-overlay
// .chat-failure: 12 14 in, a 1px rule, radius 10, the card, a soft drop.

// p2FailureOf is the launch failure that keeps agent a from starting, if any.
func (s *Store) p2FailureOf(a *FleetAgent) *LaunchFailure {
	if a == nil {
		return nil
	}
	return s.m17FailureOf(*a)
}

// p2FailureCard draws the card over a body w wide.
func (s *Store) p2FailureCard(c *ui.Context, k Ink, a *FleetAgent, f *LaunchFailure, w float32) {
	var trust func(context.Context, string) (json.RawMessage, error)
	if src, ok := s.src.(source.CardLaunch); ok {
		trust = src.TrustFolder
	}
	cw := min(560, w-32)
	ui.Box(c).Absolute().Left((w-cw)/2).Top(12).Width(cw).ZIndex(3).Padding(12, 14).Radius(k.R(10)).
		Background(k.Card).Border(1, k.Rule).Shadow(0, 6, 20, 0, k.shadow(ui.RGB(0, 0, 0).Alpha(0.18))).Key("chat-failure").Children(func() {
		s.m17FailureView(c, k, func(v float64) float32 { return float32(v) }, cw-30, f, a.ID, trust)
	})
}
