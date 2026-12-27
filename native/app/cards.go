package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// An agent card's controls (M10): the dials and route behind the tune button
// (nodes/use-agent-tuning.ts, use-card-route.ts), the tags every view wears
// (tuning-store.ts), the card menu, renames in place, checkpoint paging and
// the vault. All of it lives in Store.cards; the views are in the files
// named after their TS components.

type cardControls struct {
	// tags is every card's recorded dials (tuning-store.ts): the snapshot, then a push per card.
	tags   map[string]*AgentTuning
	seeded bool
	// tuning and routes are what the tune button read for a card, and when.
	tuning map[string]*cardTuning
	routes map[string]*cardRoute
	tune   tuneMenu
	menu   *cardMenu
	names  map[string]*nameEdit // by nameKey: one field per place a name is drawn
	// nameClick is the last click on any name (name_edit.go · nameClickOrDouble).
	nameClick nameClick
	vault     *vaultState
}

// tuneUnread is said over the box when a press asked for a tune this device cannot read.
const tuneUnread = "its model and effort can't be read from here"

type cardTuning struct {
	state *AgentTuningState
	phase string // the phase it was read at: a new one reads again
	read  bool
	error string
	// none: the last read answered with no tune at all (refused, or a device with no way to read
	// it, as a room's member): the agent's line is then words only, not a press that opens nothing.
	none bool
	// chase is the short, finite re-read after a turn (ACK_CHASE_MS); its generation drops stale timers.
	chase int
}

type cardRoute struct {
	state *CardRouteState
	read  bool
	error string
}

// ackChase is when to look for the harness's acknowledgment after turning a dial.
var ackChase = []time.Duration{400 * time.Millisecond, 1200 * time.Millisecond, 3000 * time.Millisecond}

// cardCall runs do off the UI thread and hands its answer back on it.
func cardCall[T any](s *Store, do func(context.Context) (T, error), done func(T, error)) {
	cardCallWithin(s, 15*time.Second, do, done)
}

func cardCallWithin[T any](s *Store, limit time.Duration, do func(context.Context) (T, error), done func(T, error)) {
	if s.ctx == nil {
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, limit)
	go func() {
		v, err := do(ctx)
		cancel()
		s.update(func() {
			if s.ctx.Err() == nil {
				done(v, err)
			}
		})
	}()
}

// tagOf is DialTag's reading for a card, seeding the whole fleet's on first ask.
func (s *Store) tagOf(id string) *AgentTuning {
	cc := &s.cards
	if !cc.seeded {
		cc.seeded = true
		if src, ok := s.src.(source.Tuning); ok {
			cardCall(s, src.ListTuning, func(raw json.RawMessage, err error) {
				var rows map[string]*AgentTuning
				if err != nil || json.Unmarshal(raw, &rows) != nil {
					return
				}
				if cc.tags == nil {
					cc.tags = map[string]*AgentTuning{}
				}
				// Under the pushes: a snapshot never replaces a fresher reading.
				for k, v := range rows {
					if _, held := cc.tags[k]; !held {
						cc.tags[k] = v
					}
				}
			})
		}
	}
	return cc.tags[id]
}

// applyTuningPush is one card's dials changing (terminal:tuning; SSE tuning).
func (s *Store) applyTuningPush(raw json.RawMessage) {
	var row struct {
		TerminalID string       `json:"terminalId"`
		Tuning     *AgentTuning `json:"tuning"`
	}
	if json.Unmarshal(raw, &row) != nil || row.TerminalID == "" {
		return
	}
	if s.cards.tags == nil {
		s.cards.tags = map[string]*AgentTuning{}
	}
	s.cards.tags[row.TerminalID] = row.Tuning
}

// applyCardRoutePush is one card's route moving (card-route).
func (s *Store) applyCardRoutePush(raw json.RawMessage) {
	var row struct {
		TerminalID string `json:"terminalId"`
	}
	var st CardRouteState
	if json.Unmarshal(raw, &row) != nil || row.TerminalID == "" || json.Unmarshal(raw, &st) != nil {
		return
	}
	r := s.routeOf(row.TerminalID, false)
	r.state, r.read = &st, true
}

// tuningOf is the tune button's state for a card: read on first sight and on every phase change.
func (s *Store) tuningOf(id, phase string) *cardTuning {
	cc := &s.cards
	if cc.tuning == nil {
		cc.tuning = map[string]*cardTuning{}
	}
	t := cc.tuning[id]
	if t == nil {
		t = &cardTuning{}
		cc.tuning[id] = t
	}
	if !t.read || t.phase != phase {
		t.read, t.phase = true, phase
		s.readTuning(id)
	}
	return t
}

func (s *Store) readTuning(id string) {
	src, ok := s.src.(source.Tuning)
	if !ok {
		return
	}
	cardCall(s, func(ctx context.Context) (json.RawMessage, error) { return src.TerminalTuning(ctx, id) }, func(raw json.RawMessage, err error) {
		t := s.cards.tuning[id]
		if t == nil {
			return
		}
		var st *AgentTuningState
		if err != nil || json.Unmarshal(raw, &st) != nil {
			st = nil
		}
		t.state, t.none = st, st == nil
		// A press on the agent's line that asked for this tune is answered: its menu has nothing to draw.
		if t.none && s.cards.tune.id == id {
			s.cards.tune = tuneMenu{}
			s.sayFailed(tuneUnread)
		}
	})
}

// turnDial types a dial's pick into the card (source.Tuning), then chases the acknowledgment.
func (s *Store) turnDial(id, knob, value string) {
	src, ok := s.src.(source.Tuning)
	if !ok {
		return
	}
	t := s.tuningOf(id, s.phaseOf(id))
	s.cards.tune.open = ""
	t.error = ""
	cardCall(s, func(ctx context.Context) (source.TuneAnswer, error) { return src.TuneTerminal(ctx, id, knob, value) }, func(a source.TuneAnswer, err error) {
		if err != nil {
			t.error = "the app did not answer"
			return
		}
		if !a.OK {
			t.error = a.Reason
		}
		s.readTuning(id)
		t.chase++
		gen := t.chase
		for _, d := range ackChase {
			time.AfterFunc(d, func() {
				s.update(func() {
					if t.chase == gen && s.cards.tuning[id] == t {
						s.readTuning(id)
					}
				})
			})
		}
	})
}

// routeOf is a card's route for the RTE dial, read once when wanted; card-route pushes keep it.
func (s *Store) routeOf(id string, want bool) *cardRoute {
	cc := &s.cards
	if cc.routes == nil {
		cc.routes = map[string]*cardRoute{}
	}
	r := cc.routes[id]
	if r == nil {
		r = &cardRoute{}
		cc.routes[id] = r
	}
	if want && !r.read {
		r.read = true
		if src, ok := s.src.(source.CardRoutes); ok {
			cardCall(s, func(ctx context.Context) (json.RawMessage, error) { return src.TerminalRoute(ctx, id) }, func(raw json.RawMessage, err error) {
				var st CardRouteState
				if err == nil && json.Unmarshal(raw, &st) == nil && st.Route != "" {
					r.state = &st
				}
			})
		}
	}
	return r
}

// pickRoute sets a card's route (source.CardRoutes): a refusal is a sentence, not a throw.
func (s *Store) pickRoute(id, route string) {
	src, ok := s.src.(source.CardRoutes)
	if !ok {
		return
	}
	r := s.routeOf(id, false)
	s.cards.tune.open = ""
	r.error = ""
	cardCall(s, func(ctx context.Context) (json.RawMessage, error) { return src.TerminalRouteSet(ctx, id, route) }, func(raw json.RawMessage, err error) {
		if err != nil {
			r.error = err.Error()
			return
		}
		var refused struct {
			Error *string `json:"error"`
		}
		if json.Unmarshal(raw, &refused) == nil && refused.Error != nil {
			r.error = *refused.Error
			return
		}
		var st CardRouteState
		if json.Unmarshal(raw, &st) == nil {
			r.state = &st
		}
	})
}

// phaseOf is a card's turn phase, as the activity says it.
func (s *Store) phaseOf(id string) string {
	if a, ok := s.Activity[id]; ok && a.Phase != "" {
		return a.Phase
	}
	return "idle"
}

// cardNode is the canvas node behind an id (nil when it is not on the canvas).
func (s *Store) cardNode(id string) *Card {
	if s.Workspace == nil {
		return nil
	}
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].ID == id {
			return &s.Workspace.Nodes[i]
		}
	}
	return nil
}

// served is a card that is a line into a session at someone else's app.
func (n *Card) served() bool {
	return n != nil && len(n.ServedSession) > 0 && string(n.ServedSession) != "null"
}
