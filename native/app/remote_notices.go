package app

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// WHAT ENTERS THE CAPSULE FROM THE ACCOUNT'S OTHER MACHINES, TOLD AS THIS MACHINE'S IS (owner
// 2026-11-29, 2026-12-24). This machine's own entries are told by main; the others' are read here
// (m17_remote_hitl.go), so an entry is told to main's notifier as it comes into the capsule, and
// settled as it leaves. The logs are read on a clock of their own: the capsule's reads stop with
// the capsule out of sight, which is when a notification is wanted.
//
// The first sight of a machine says nothing: what it held before this window knew it is not news. A
// read of it that fails forgets nothing; gone for remoteGoneAfter, its return is a first sight.

const remoteGoneAfter = 2 * time.Minute

type remoteHeld struct {
	sig, machine, kind string
}

// remoteNotices is on the UI thread.
type remoteNotices struct {
	held  map[string]remoteHeld // kind and key → why it is held
	known map[string]time.Time  // side and machine → when it was last read
}

type remoteEntry struct {
	key, sig string
	note     source.RemoteNotice
}

// remoteNoticeStep is one look: what is new, and what has left, with the sides that were read
// (side is "agent " or "item " and the machine).
func remoteNoticeStep(was remoteNotices, entries []remoteEntry, read []string, now time.Time) (next remoteNotices, tell []source.RemoteNotice, over []remoteHeldKey) {
	next = remoteNotices{held: map[string]remoteHeld{}, known: map[string]time.Time{}}
	reading := map[string]bool{}
	for _, side := range read {
		reading[side], next.known[side] = true, now
	}
	for side, at := range was.known {
		if !reading[side] && now.Sub(at) < remoteGoneAfter {
			next.known[side] = at
		}
	}
	for _, e := range entries {
		kind := noticeSide(e.note.Kind)
		side, id := kind+" "+e.note.MachineID, kind+" "+e.key
		next.held[id] = remoteHeld{sig: e.sig, machine: e.note.MachineID, kind: kind}
		if _, seen := was.known[side]; seen && was.held[id].sig != e.sig {
			tell = append(tell, e.note)
		}
	}
	for id, h := range was.held {
		if _, still := next.held[id]; still {
			continue
		}
		side := h.kind + " " + h.machine
		if _, known := next.known[side]; known && !reading[side] {
			next.held[id] = h // only a read that failed
			continue
		}
		over = append(over, remoteHeldKey{key: id[len(h.kind)+1:], kind: h.kind})
	}
	return next, tell, over
}

type remoteHeldKey struct{ key, kind string }

func noticeSide(kind string) string {
	if kind == "artifact" {
		return "item"
	}
	return "agent"
}

// remoteNoticeEntries is the capsule's entries of other machines, and which sides were read.
func (s *Store) remoteNoticeEntries() (entries []remoteEntry, read []string) {
	place := func(p m17RemotePlace, n source.RemoteNotice) source.RemoteNotice {
		n.MachineID, n.MachineName, n.WorkspaceID, n.WorkspaceName = p.MachineID, p.MachineName, p.WorkspaceID, p.WorkspaceName
		return n
	}
	for _, e := range s.m17RemoteAgents() {
		// Each reply is news: its turn's number, which a restart of that machine keeps. A wait, by when it began.
		sig := fmt.Sprintf("reply %d", e.Turns)
		if e.Why == "waiting" {
			sig = "waiting " + phoneSince(e.Since)
		}
		entries = append(entries, remoteEntry{m17RemoteFaceKey(e.MachineID, e.AgentID), sig, place(e.m17RemotePlace, source.RemoteNotice{Kind: e.Why, ID: e.AgentID, Name: e.Name})})
	}
	for _, e := range s.m17RemoteItems() {
		entries = append(entries, remoteEntry{m17RemoteFaceKey(e.MachineID, e.ID), "in", place(e.m17RemotePlace, source.RemoteNotice{Kind: "artifact", ID: e.ID, Name: e.Title, ItemKind: e.Kind})})
	}
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.Local || m.Snapshot == nil {
			continue
		}
		read = append(read, "agent "+m.ID)
		if q := s.m17.remoteLogs[m.ID]; q != nil {
			q.mu.Lock()
			logged := q.cutoff != nil
			q.mu.Unlock()
			if logged {
				read = append(read, "item "+m.ID)
			}
		}
	}
	return entries, read
}

// remoteNoticesLook tells main what came and what left since the last look, on the UI thread.
func (s *Store) remoteNoticesLook() {
	to, ok := s.src.(source.RemoteNotifier)
	if !ok || s.member != nil {
		return
	}
	entries, read := s.remoteNoticeEntries()
	next, tell, over := remoteNoticeStep(s.remoteTold, entries, read, time.Now())
	s.remoteTold = next
	if len(tell) == 0 && len(over) == 0 {
		return
	}
	go func() {
		for _, o := range over {
			if err := to.SettleRemote(o.key, o.kind); err != nil {
				log.Printf("[cookrew] a notification of another machine was not taken down: %v", err)
			}
		}
		for _, n := range tell {
			if err := to.NotifyRemote(n); err != nil {
				log.Printf("[cookrew] another machine's news was not told: %v", err)
			}
		}
	}()
}

// runRemoteNotices reads the other machines' logs whether or not the capsule is in sight.
func (s *Store) runRemoteNotices(ctx context.Context) {
	if _, ok := s.src.(source.RemoteNotifier); !ok {
		return
	}
	t := time.NewTicker(m17RemoteEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.update(func() {
				for i := range s.Machines {
					if m := &s.Machines[i]; !m.Local && m.Snapshot != nil {
						s.m17RemoteRead(m.ID)
					}
				}
				s.remoteNoticesLook()
			})
		}
	}
}

// openFromNote is a notification pressed (main/index.ts · openFromNote): the card it told of, as a
// press on its row in the capsule opens it.
func (s *Store) openFromNote(payload json.RawMessage) {
	var to struct {
		Kind        string `json:"kind"`
		ID          string `json:"id"`
		WorkspaceID string `json:"workspaceId"`
		MachineID   string `json:"machineId"`
	}
	if json.Unmarshal(payload, &to) != nil || to.ID == "" {
		return
	}
	if to.MachineID != "" {
		s.openRemoteFromNote(to.Kind, to.ID, to.MachineID)
		return
	}
	if s.p6.guest != nil {
		s.leaveGuest()
	}
	front := s.frontWorkspace()
	away := front == nil || front.ID != to.WorkspaceID
	if to.Kind == "agent" {
		if away {
			s.p6OpenAgent(to.WorkspaceID, to.ID, true)
			return
		}
		s.openFull(to.ID)
		return
	}
	if away {
		s.p6OpenItems(to.WorkspaceID, to.ID, true)
	} else {
		s.openItem(to.ID)
	}
	if art, ok := s.m17ArtifactByID(to.ID); ok {
		s.m17Seen(art.ID, art.At)
	}
}

func (s *Store) openRemoteFromNote(kind, id, machine string) {
	var agent *m17RemoteAgent
	for _, e := range s.m17RemoteAgents() {
		if kind == "agent" && e.MachineID == machine && e.AgentID == id {
			agent = &e
		}
	}
	for _, e := range s.m17RemoteItems() {
		if kind == "item" && e.MachineID == machine && e.ID == id {
			s.m17RemoteSeen(machine, id, e.At)
		}
	}
	s.enterMachine(machine)
	if g := s.p6.guest; g != nil && g.id == machine {
		g.chatJump = agent
	}
}
