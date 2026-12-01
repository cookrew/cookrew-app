package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// AccountWays at the foot of the first run's tool check: the head, the
// Magpie switches, the subscription/API key ways and the own endpoint.
// Same page as P5's preflight (ref-p5.mjs ways), cropped to .fr-accounts.
func TestP1ParityAccountWays(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	s.first = &firstRun{stage: "preflight", rows: p5PreflightRows(t)}
	s.access.state = &source.AccessState{KeyStore: "keychain", Rows: []struct {
		ID, Title, Does string
	}{{"endpoint", "Use your own endpoint", "Any service that speaks the Anthropic or OpenAI API. You bring the address, key and model."}}}
	// What the reference page's bridge answers: the demo route (Magpie online,
	// the harnesses signed in) and Magpie on, the remote off.
	route := p5Route()
	// cleanRoute's harnesses (route-fixture.ts): Claude Code signed in, so the lede is "Ready".
	yes := true
	route.Harnesses = []HarnessRow{
		{ID: "claude", Name: "Claude Code", Installed: true, SignedIn: &yes, InDock: true},
		{ID: "codex", Name: "Codex", Installed: true, SignedIn: &yes, InDock: true},
		{ID: "opencode", Name: "OpenCode"},
		{ID: "pi", Name: "Pi", Installed: true},
	}
	s.routing = &routing{read: true, available: true, state: route}
	// The reference page is a desktop: it offers Magpie's own settings.
	s.src = p1GuideSource{p2DeskSource: s.src.(p2DeskSource), MagpieGuide: newSettingsSource(t)}
	s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true}}
	settle()
	p5Shot(t, "ways", s, 1180, 1900, image.Rect(275, 975, 905, 1508), 4.5, 0.06)
}

// p1GuideSource is the P5 desk source with the desktop's Magpie guide beside it.
type p1GuideSource struct {
	p2DeskSource
	source.MagpieGuide
}
