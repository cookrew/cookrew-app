package app

import (
	"encoding/json"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The opt-in WASM prototype places the renderer's sandboxed replica over the canvas.
type p2Replica struct {
	on    bool
	card  string
	boot  string
	local bool
	// fixture feeds the recorded page itself (?replicaFixture=1): the prototype's proof,
	// since nothing on this machine answers the copy's socket yet.
	fixture    bool
	line       source.CastLine
	generation uint64
	seen       bool
}

func (s *Store) p2ReplicaOpen(path string) {
	if s.replica.fixture {
		return // the recorded page is fed straight in; there is no line to open
	}
	lines, ok := s.src.(source.ReplicaLines)
	if !ok || s.replica.card == "" {
		s.p2ReplicaCall("closed")
		return
	}
	generation := s.replica.generation
	s.replica.line = lines.OpenReplica(s.replica.card, path, s.replica.local, source.CastHandlers{
		OnMessage: func(m map[string]any) {
			raw, err := json.Marshal(m)
			if err == nil {
				s.update(func() {
					if s.replica.generation == generation {
						s.p2ReplicaCall("take", string(raw))
					}
				})
			}
		},
		OnClose: func() {
			s.update(func() {
				if s.replica.generation == generation {
					s.p2ReplicaCall("closed")
				}
			})
		},
	})
}

func (s *Store) p2ReplicaClose() {
	s.replica.generation++
	if l := s.replica.line; l != nil {
		s.replica.line = nil
		l.Close()
	}
}

func (s *Store) p2ReplicaBoot() {
	if id := s.replica.boot; id != "" && s.Workspace != nil {
		if card := s.itemCard(id); card != nil && card.Kind == "browser" {
			s.replica.boot = ""
			s.openItem(id)
		}
	}
}

func (s *Store) p2ReplicaPass() {
	if s.replica.on && !s.replica.seen && s.replica.card != "" {
		s.p2ReplicaClose()
		s.replica.card = ""
		s.p2ReplicaRemove()
	}
	s.replica.seen = false
}
