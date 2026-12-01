package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The import sheet (ImportServedSheet.tsx) and its gate (ImportGate.tsx), over
// the workspaces stop. Data: ref-p3-shots.mjs · importPatch.
const (
	p3Teams = `[{"name":"Release Room","savedAt":2000,"nodeCount":5,"terminalCount":3},{"name":"Docs Site","savedAt":1000,"nodeCount":2,"terminalCount":1}]`
	p3Held  = `[{"seat":{"id":"s1","team":"@ada/review-desk","source":"bought","createdAt":5}},{"seat":{"id":"s2","team":"@kim/night-shift","source":"granted","by":"kim","createdAt":4,"endedAt":9}}]`
	p3Face  = `{"name":"Review Desk","serviceId":"svc-1","slug":"review-desk","door":"door-1","access":"account","paymentRails":[],"version":3,"agents":4}`
)

func TestP3ParityImport(t *testing.T) {
	sheet := image.Rect(370, 110, 810, 650)
	t.Run("shelves", func(t *testing.T) {
		s := p3Store(t, StopWorkspaces)
		s.teams.imp = &importSheet{shelves: shelvesOf(p3JSON[[]source.TeamMeta](t, p3Teams), p3JSON[[]heldSeatRow](t, p3Held))}
		p3Shot(t, "import-shelves", s, sheet, 4.5, 0.06)
	})
	t.Run("face", func(t *testing.T) {
		s := p3Store(t, StopWorkspaces)
		face := p3JSON[serveFace](t, p3Face)
		s.teams.imp = &importSheet{link: "@ada/review-desk", preview: &face,
			shelves: shelvesOf(p3JSON[[]source.TeamMeta](t, p3Teams), p3JSON[[]heldSeatRow](t, p3Held))}
		p3Shot(t, "import-face", s, sheet, 4.5, 0.06)
	})
}

// The gate (GateSheet.tsx) at its two stable steps: the rail chosen and the
// price quoted (pay), and the walk still asking who this Mac is (identify).
func p3Gate(t *testing.T, phase servePhase, accepted bool) *importGate {
	face := p3JSON[serveFace](t, p3Face)
	m := &importSheet{link: "@ada/review-desk", preview: &face}
	g := &importGate{sheet: m, link: "@ada/review-desk", face: face, phase: &phase, now: 1, busy: !accepted,
		facts: gateFacts{Door: "install", Team: "@ada/review-desk", Owner: "ada"}}
	if accepted {
		g.facts.Account = "me"
	}
	if phase.Kind == "pay" {
		g.quoted = phase.Rails
		g.railID = "stripe"
	}
	m.gate = g
	return g
}

func TestP3ParityGate(t *testing.T) {
	sheet := image.Rect(340, 60, 840, 700)
	pay := servePhase{Kind: "pay", Rails: []serveRail{{Rail: "stripe", Price: "2.00", Asset: "USD", Expiry: 0}}}
	for _, tc := range []struct {
		name     string
		phase    servePhase
		accepted bool
	}{
		{"gate-pay", pay, true},
		// The door has not answered yet: no banner, and the primary waits as ….
		{"gate-identify", servePhase{Kind: "identify"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := p3Store(t, StopWorkspaces)
			s.teams.imp = p3Gate(t, tc.phase, tc.accepted).sheet
			p3Shot(t, tc.name, s, sheet, 4.5, 0.06)
		})
	}
}
