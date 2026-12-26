package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// IMPORT A SERVED TEAM (ImportServedSheet.tsx): paste an address, read the
// team's public face, then place one orch card — or, at a paid door, meet the
// gate first (import_gate.go). Two shelves sit under the field: teams saved
// here and seats this account holds (import-shelves.ts).

const importTSX = "ImportServedSheet.tsx"

type browsedTeam struct {
	Title    string  `json:"title"`
	Door     string  `json:"door"`
	Agents   int     `json:"agents"`
	Access   string  `json:"access"`
	PriceUSD *string `json:"priceUsd"`
	Live     bool    `json:"live"`
	Link     string  `json:"link"`
}

type importAccount struct {
	handle string
	teams  []browsedTeam
}

type importSheet struct {
	link    string
	busy    bool
	problem string
	preview *serveFace
	account *importAccount
	shelves importShelves
	gate    *importGate
}

// importReasons is the sheet's REASONS, as written.
var importReasons = map[string]string{
	"bad-address":  tsw(importTSX, "That doesn't look like a served address."),
	"not-serving":  tsw(importTSX, "Nobody is serving a team at that address."),
	"offline":      tsw(importTSX, "That team is listed, but the machine it runs on is offline right now."),
	"flaky":        tsw(importTSX, "That team is live, but it didn't answer just now. Try again."),
	"unreachable":  tsw(importTSX, "Couldn't reach that address — is the app running and on your network?"),
	"desktop-only": tsw(importTSX, "Served teams can only be imported from the desktop app."),
}

var (
	importSideFault = tsw(importTSX, "Something went wrong on this side. Try again.")
	importUnread    = tsw(importTSX, "Couldn't read that address.")
)

func reasonWords(reason, otherwise string) string {
	if s, ok := importReasons[reason]; ok {
		return s
	}
	return otherwise
}

// openImportServed opens the sheet; a prefill (an address that came by link) is looked up at once.
func (s *Store) openImportServed(prefill string) {
	if _, ok := s.src.(source.Serve); !ok {
		return
	}
	s.moreOpen = false
	m := &importSheet{link: prefill}
	s.teams.imp = m
	var teams []source.TeamMeta
	var held []heldSeatRow
	pending := 2
	shelve := func() {
		if pending--; pending == 0 && s.teams.imp == m {
			m.shelves = shelvesOf(teams, held)
		}
	}
	if t, ok := s.src.(source.Teams); ok {
		later(s, 15*time.Second, t.TeamList, func(v []source.TeamMeta, err error) { teams = v; shelve() })
	} else {
		shelve()
	}
	if owner, ok := s.src.(source.AccountOwner); ok {
		later(s, 15*time.Second, func(ctx context.Context) ([]heldSeatRow, error) {
			v, err := accountRead[struct{ Held []heldSeatRow }](ctx, owner, "seats", true)
			return v.Held, err
		}, func(v []heldSeatRow, err error) { held = v; shelve() })
	} else {
		shelve()
	}
	if prefill != "" {
		s.importLookUp(m)
	}
}

func (s *Store) importLookUp(m *importSheet) {
	serve := s.src.(source.Serve)
	link := jsTrim(m.link)
	if m.busy || link == "" {
		return
	}
	m.busy, m.problem, m.account = true, "", nil
	type answer struct {
		browse, inspect json.RawMessage
	}
	later(s, 30*time.Second, func(ctx context.Context) (answer, error) {
		b, err := serve.ServeBrowse(ctx, link)
		if err != nil {
			return answer{}, err
		}
		var ok struct{ OK bool }
		json.Unmarshal(b, &ok)
		if ok.OK {
			return answer{browse: b}, nil
		}
		i, err := serve.ServeInspect(ctx, link)
		return answer{inspect: i}, err
	}, func(a answer, err error) {
		m.busy = false
		switch {
		case err != nil:
			m.problem = importSideFault
		case a.browse != nil:
			var b struct {
				Handle string        `json:"handle"`
				Teams  []browsedTeam `json:"teams"`
			}
			json.Unmarshal(a.browse, &b)
			m.account = &importAccount{b.Handle, b.Teams}
			if len(b.Teams) == 0 {
				m.problem = "@" + b.Handle + tsw(importTSX, " is not serving anything right now.")
			}
		default:
			m.readFace(a.inspect)
		}
	})
}

func (m *importSheet) readFace(raw json.RawMessage) {
	var r struct {
		OK     bool      `json:"ok"`
		Face   serveFace `json:"face"`
		Reason string    `json:"reason"`
	}
	json.Unmarshal(raw, &r)
	if r.OK {
		m.preview = &r.Face
	} else {
		m.problem = reasonWords(r.Reason, importUnread)
	}
}

// importChoose reads one team's face from an owner's list (or a held seat's address).
func (s *Store) importChoose(m *importSheet, link string) {
	serve := s.src.(source.Serve)
	m.link, m.account, m.problem, m.busy = link, nil, "", true
	later(s, 30*time.Second, func(ctx context.Context) (json.RawMessage, error) { return serve.ServeInspect(ctx, link) },
		func(raw json.RawMessage, err error) {
			m.busy = false
			if err != nil {
				m.problem = importSideFault
				return
			}
			m.readFace(raw)
		})
}

// importPlaceSaved is a saved team becoming a session workspace (POST /api/templates/import).
func (s *Store) importPlaceSaved(m *importSheet, team string) {
	t, ok := s.src.(source.Teams)
	if !ok || m.busy {
		return
	}
	m.busy, m.problem = true, ""
	later(s, time.Minute, func(ctx context.Context) (struct{}, error) { return struct{}{}, t.TemplateImport(ctx, team) },
		func(_ struct{}, err error) {
			m.busy = false
			if err != nil {
				m.problem = tsw(importTSX, "Couldn't open ") + team + tsw(importTSX, ". Try again.")
				return
			}
			s.importDone(m)
		})
}

// importPlace places the orch card; paid is what the gate settled on, if anything.
func (s *Store) importPlace(m *importSheet, paid *source.Paid) {
	serve := s.src.(source.Serve)
	if m.busy {
		return
	}
	m.busy, m.problem = true, ""
	link := jsTrim(m.link)
	later(s, time.Minute, func(ctx context.Context) (json.RawMessage, error) { return serve.ServeImport(ctx, link, paid) },
		func(raw json.RawMessage, err error) {
			m.busy = false
			if err != nil {
				m.problem = importSideFault
				return
			}
			var r struct {
				OK     bool   `json:"ok"`
				Reason string `json:"reason"`
			}
			json.Unmarshal(raw, &r)
			if !r.OK {
				m.gate = nil
				m.problem = reasonWords(r.Reason, tsw(importTSX, "Couldn't import that team."))
				return
			}
			s.importDone(m)
		})
}

func (s *Store) importDone(m *importSheet) {
	if s.teams.imp == m {
		s.closeImport()
	}
	s.reloadWorkspaces()
}

func (s *Store) closeImport() {
	if m := s.teams.imp; m != nil && m.gate != nil {
		m.gate.stop()
	}
	s.teams.imp = nil
}

// importTeam: a paid door meets the gate; a free one places at once.
func (s *Store) importTeam(m *importSheet) {
	if m.busy || m.preview == nil {
		return
	}
	if m.preview.Access == "paid" {
		s.openImportGate(m)
		return
	}
	s.importPlace(m, nil)
}
