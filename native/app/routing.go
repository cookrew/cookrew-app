package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The routing panel's state (routing/use-route-state.ts, RoutingPanel.tsx):
// the gateway's RouteState, read when the panel opens and kept by RouteChanged.

type routing struct {
	open        bool
	state       *RouteState
	read        bool // an answer came (or the source has no routing)
	available   bool
	err         string
	addOpen     bool
	catalogue   bool
	setupFolded bool
	agents      *routingAgents
}

func (s *Store) openRouting() {
	s.moreOpen = false
	if s.routing == nil {
		s.routing = &routing{}
	}
	s.routing.open, s.routing.err, s.routing.addOpen = true, "", false
	s.readRoute()
	s.readAccess()
	s.readModelGuide()
	s.readShare()
}

func (s *Store) readRoute() {
	if s.routing == nil {
		s.routing = &routing{}
	}
	r := s.routing
	rt, ok := s.src.(source.Routing)
	if !ok {
		r.read, r.available = true, false
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		raw, err := rt.RouteState(ctx)
		s.update(func() {
			r.read = true
			if err != nil {
				r.available = r.state != nil
				if r.state != nil {
					r.err = "routing not read: " + err.Error()
				}
				return
			}
			r.err = ""
			s.applyRoute(raw)
		})
	}()
}

// applyRoute takes a whole RouteState (route:state, its answers, the route event).
func (s *Store) applyRoute(raw json.RawMessage) {
	if s.routing == nil {
		s.routing = &routing{}
	}
	var st RouteState
	if json.Unmarshal(raw, &st) != nil || st.Status == "" {
		return
	}
	s.routing.state, s.routing.read, s.routing.available = &st, true, true
	s.syncAccountNudge()
}

func (s *Store) routeDo(do func(context.Context, source.Routing) (json.RawMessage, error)) {
	rt, ok := s.src.(source.Routing)
	if !ok {
		return
	}
	r := s.routing
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		raw, err := do(ctx, rt)
		s.update(func() {
			if err != nil {
				r.err = err.Error()
				return
			}
			r.err = ""
			s.applyRoute(raw)
		})
	}()
}

func (s *Store) setDefaultRoute(id string) {
	var model *string
	if id != "direct" {
		model = &id
	}
	s.routeDo(func(ctx context.Context, rt source.Routing) (json.RawMessage, error) {
		return rt.RouteSetDefault(ctx, model)
	})
}

func (s *Store) setSharedMcp(on bool) {
	s.routeDo(func(ctx context.Context, rt source.Routing) (json.RawMessage, error) {
		return rt.RouteSetSharedMcp(ctx, on)
	})
}

// runningLabel is setup-line-state.ts · runningLabel: what a button reads while its line runs.
func (s *Store) runningLabel(line string) string {
	r := s.setupRun
	if r == nil || !r.running || r.line != line {
		return ""
	}
	last := r.lastLine
	if len([]rune(last)) > 60 {
		last = string([]rune(last)[:59]) + "…"
	}
	if last == "" {
		return "running…"
	}
	return "running… " + last
}
