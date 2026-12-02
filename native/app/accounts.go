package app

import (
	"context"
	"encoding/json"
	"time"
)

// The account's other machines on the devices level (use-zoom-fleet.ts):
// the registry's list every minute (ACCOUNT_REFRESH_MS), and each online
// machine's own fleet and gauges, read with the key this one holds for it,
// every 15 s (REMOTE_BACKGROUND_MS). This machine stays first; the others
// keep the registry's order.

const (
	accountEvery = 60 * time.Second
	remoteEvery  = 15 * time.Second
)

type accountAnswer struct {
	OK       bool             `json:"ok"`
	Reason   string           `json:"reason"`
	Machines []AccountMachine `json:"machines"`
}

// runAccount keeps s.Machines' others current until ctx ends.
func (s *Store) runAccount(ctx context.Context) {
	var list []AccountMachine
	readList := func() {
		c, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		raw, err := s.src.AccountMachines(c)
		var a accountAnswer
		if err != nil || json.Unmarshal(raw, &a) != nil || !a.OK {
			return // signed out, offline or refused: the devices show this machine alone
		}
		list = a.Machines
		s.update(func() { s.applyAccount(list) })
	}
	readRemote := func() {
		for _, m := range list {
			if m.Current || !m.Online {
				continue
			}
			c, cancel := context.WithTimeout(ctx, 10*time.Second)
			fleet, ferr := s.src.FleetOf(c, m.ID)
			gauges, _ := s.src.GaugesOf(c, m.ID)
			cancel()
			id := m.ID
			s.update(func() { s.applyRemote(id, fleet, ferr == nil, gauges) })
		}
	}
	readList()
	readRemote()
	listTick, remoteTick := time.NewTicker(accountEvery), time.NewTicker(remoteEvery)
	defer listTick.Stop()
	defer remoteTick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-listTick.C:
			readList()
		case <-remoteTick.C:
			readRemote()
		}
	}
}

// applyAccount lays the registry's list over what is known: this machine
// first, the others in the list's order, each keeping what was read of it.
func (s *Store) applyAccount(list []AccountMachine) {
	known := map[string]Machine{}
	var local *Machine
	for i := range s.Machines {
		if s.Machines[i].Local {
			m := s.Machines[i]
			local = &m
			continue
		}
		known[s.Machines[i].ID] = s.Machines[i]
	}
	out := []Machine{}
	if local == nil {
		local = &Machine{ID: "this-desktop", Local: true, Online: true}
	}
	for _, a := range list {
		if a.Current {
			local.ID = a.ID
			local.Name = a.Name
		}
	}
	out = append(out, *local)
	for _, a := range list {
		if a.Current {
			continue
		}
		m, ok := known[a.ID]
		if !ok {
			m = Machine{ID: a.ID, Reading: a.Online}
		}
		m.Name, m.Online, m.SignedIn = a.Name, a.Online, a.SignedIn
		if a.Profile != nil {
			m.OS = a.Profile.OS
		}
		m.Listed = a.Workspaces
		m.sandboxDevice = a.Sandbox != nil
		if !a.Online {
			m.Snapshot, m.Gauges, m.Reading = nil, nil, false
		}
		out = append(out, m)
	}
	s.Machines = out
}

// applyRemote takes one machine's answer. A failed read keeps what was read
// before; a machine that answered nothing is said to be not answering.
func (s *Store) applyRemote(id string, fleet json.RawMessage, ok bool, gauges json.RawMessage) {
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.ID != id || m.Local {
			continue
		}
		m.Reading = false
		if ok && len(fleet) > 0 && string(fleet) != "null" {
			var snap FleetSnapshot
			if json.Unmarshal(fleet, &snap) == nil && snap.Machine.Name != "" {
				m.Snapshot = &snap
			}
		}
		if len(gauges) > 0 && string(gauges) != "null" {
			var g Gauges
			if json.Unmarshal(gauges, &g) == nil {
				m.Gauges = &g
			}
		}
	}
}
