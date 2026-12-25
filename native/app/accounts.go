package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The account's other machines on the devices level (use-zoom-fleet.ts):
// the registry's list every minute (ACCOUNT_REFRESH_MS), and each online
// machine's own fleet and gauges, read with the key this one holds for it,
// every 15 s (REMOTE_BACKGROUND_MS). This machine stays first; the others
// keep the registry's order.

const (
	accountEvery = 60 * time.Second
	remoteEvery  = 15 * time.Second
	// A machine just made (a sandbox order gone ready) is looked for at once and
	// then this often, until it is read or arriveFor has passed: it does not wait
	// for the next minute's list.
	arriveEvery = 1500 * time.Millisecond
	arriveFor   = 45 * time.Second
)

type accountAnswer struct {
	OK       bool             `json:"ok"`
	Reason   string           `json:"reason"`
	Machines []AccountMachine `json:"machines"`
}

// hereEvery is how often this machine's own gauges are read. Under the daemon's
// 15 s (machine-gauges.ts · CPU_BASE_MAX_MS), so its CPU is the share of the
// whole time since the last reading, not of a quarter of a second.
var hereEvery = 10 * time.Second

// readHereGauges reads this machine's gauges once.
func (s *Store) readHereGauges(ctx context.Context, src source.Source, update func(func())) {
	raw, err := src.Gauges(ctx)
	if err != nil || len(raw) == 0 || string(raw) == "null" {
		return
	}
	var g Gauges
	if json.Unmarshal(raw, &g) == nil {
		update(func() { s.localGauges(&g) })
	}
}

// runHereGauges keeps this machine's gauges current until ctx ends: read once at
// launch, they showed the launch's own load (CPU 99%) for as long as the app ran.
func (s *Store) runHereGauges(ctx context.Context, src source.Source, update func(func())) {
	tick := time.NewTicker(hereEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			c, cancel := context.WithTimeout(ctx, 15*time.Second)
			s.readHereGauges(c, src, update)
			cancel()
		}
	}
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
		s.update(func() { s.applyAccount(a.Machines) })
	}
	readOne := func(m AccountMachine) bool {
		c, cancel := context.WithTimeout(ctx, 10*time.Second)
		// Both at once: one round trip to that machine, not two.
		gaugesRead := make(chan json.RawMessage, 1)
		go func() {
			g, _ := s.src.GaugesOf(c, m.ID)
			gaugesRead <- g
		}()
		fleet, ferr := s.src.FleetOf(c, m.ID)
		s.update(func() {
			s.applyRemote(m.ID, fleet, ferr == nil, nil)
			s.remoteNoticesLook()
		})
		gauges := <-gaugesRead
		cancel()
		if len(gauges) > 0 {
			s.update(func() { s.applyRemote(m.ID, nil, false, gauges) })
		}
		return ferr == nil && len(fleet) > 0 && string(fleet) != "null"
	}
	readRemote := func() {
		for _, m := range list {
			if !m.Current && m.Online {
				readOne(m)
			}
		}
	}
	// arrive reads the list and the new machine until it answers (arriveEvery, arriveFor).
	arrive := func(id string) {
		until := time.Now().Add(arriveFor)
		for {
			readList()
			for _, m := range list {
				if m.ID == id && !m.Current && m.Online && readOne(m) {
					return
				}
			}
			if time.Now().After(until) {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(arriveEvery):
			}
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
		case id := <-s.accountArrive:
			arrive(id)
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
			// The machine this store stands in may itself be a sandbox (a phone opens into one): its line offers SHARE.
			local.sandboxDevice = a.Sandbox != nil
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
		m.lastSeen = 0
		if a.LastSeenAt != nil {
			m.lastSeen = *a.LastSeenAt
		}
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

// machineArriving asks runAccount to look for a machine just made now, not at the
// next minute's list (a sandbox order gone ready: its device is not on the page yet).
func (s *Store) machineArriving(id string) {
	if s.accountArrive == nil || id == "" {
		return
	}
	for i := range s.Machines {
		if s.Machines[i].ID == id && s.Machines[i].Snapshot != nil {
			return
		}
	}
	select {
	case s.accountArrive <- id:
	default: // one already asked; its look reads the list again
	}
}
