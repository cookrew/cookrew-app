package app

import (
	"context"
	"encoding/json"
	"math"
	"sort"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// M17 · zoom/hitl-artifacts.ts and zoom/bar-seen.ts: the activity log folded to
// the browsers and notes agents changed, what the bar's ARTIFACTS group still
// shows (not yet looked at), and the book of what was looked at.

type m17LogEvent struct {
	Type          string  `json:"type"`
	EntityID      string  `json:"entityId"`
	EntityName    string  `json:"entityName"`
	WorkspaceID   string  `json:"workspaceId"`
	WorkspaceName string  `json:"workspaceName"`
	Actor         string  `json:"actor"`
	Timestamp     float64 `json:"timestamp"`
}

type m17Artifact struct {
	ID            string  `json:"id"`
	Kind          string  `json:"kind"` // note | browser
	Title         string  `json:"title"`
	WorkspaceID   string  `json:"workspaceId"`
	WorkspaceName string  `json:"workspaceName"`
	At            float64 `json:"at"`
}

type m17Artifacts struct {
	entries map[string]m17Artifact
	gone    map[string]float64
	ready   bool
	started bool
	alive   bool
	// booted: the first read landed; liveFirst: the oldest change that landed before it.
	booted    bool
	liveFirst float64
	// booting: a read is in flight.
	booting bool
	// book is what was looked at (bar-seen.ts), and cutoff the newest change before the bar existed.
	book    map[string]float64
	cutoff  *float64
	version uint64
	dirty   bool
}

var (
	m17Kinds    = map[string]string{"note.created": "note", "note.updated": "note", "browser.created": "browser", "browser.navigated": "browser"}
	m17GoneType = map[string]bool{"note.deleted": true, "browser.closed": true}
	m17Agents   = map[string]bool{"agent": true, "orch": true}
)

const (
	m17BootLimit     = 200
	m17BootRetry     = 15 * time.Second
	m17GoneKept      = 2000
	m17BookPruneAt   = 2000
	m17ArtifactTypes = "note.created,note.updated,browser.created,browser.navigated"
	m17EndingTypes   = "note.deleted,browser.closed,workspace.deleted"
)

func (s *Store) m17art() *m17Artifacts {
	a := &s.m17.art
	if a.entries == nil {
		a.entries, a.gone, a.book = map[string]m17Artifact{}, map[string]float64{}, map[string]float64{}
	}
	return a
}

// m17AsLogEvent is hitl-artifacts.ts · asLogEvent.
func m17AsLogEvent(raw json.RawMessage) (m17LogEvent, bool) {
	var probe map[string]json.RawMessage
	if json.Unmarshal(raw, &probe) != nil || probe == nil {
		return m17LogEvent{}, false
	}
	for _, k := range []string{"type", "entityId", "entityName", "workspaceId", "workspaceName", "actor"} {
		var str string
		if json.Unmarshal(probe[k], &str) != nil {
			return m17LogEvent{}, false
		}
	}
	var ts float64
	if json.Unmarshal(probe["timestamp"], &ts) != nil || math.IsInf(ts, 0) || math.IsNaN(ts) {
		return m17LogEvent{}, false
	}
	var e m17LogEvent
	if json.Unmarshal(raw, &e) != nil {
		return m17LogEvent{}, false
	}
	return e, true
}

// m17Fold is hitl-artifacts.ts · foldArtifacts over the store's own state.
func (s *Store) m17Fold(events []m17LogEvent) { m17FoldInto(s.m17art(), events) }

// m17FoldInto folds events into one log: this machine's, or another's read.
func m17FoldInto(a *m17Artifacts, events []m17LogEvent) {
	if a.entries == nil {
		a.entries, a.gone = map[string]m17Artifact{}, map[string]float64{}
	}
	sorted := append([]m17LogEvent{}, events...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Timestamp < sorted[j].Timestamp })
	changed := false
	for _, e := range sorted {
		if m17GoneType[e.Type] {
			if at, ok := a.gone[e.EntityID]; ok && at >= e.Timestamp {
				continue
			}
			delete(a.gone, e.EntityID)
			a.gone[e.EntityID] = e.Timestamp
			if len(a.gone) > m17GoneKept {
				oldest, key := math.Inf(1), ""
				for k, at := range a.gone {
					if at < oldest {
						oldest, key = at, k
					}
				}
				delete(a.gone, key)
			}
			if entry, ok := a.entries[e.EntityID]; ok && entry.At <= e.Timestamp {
				delete(a.entries, e.EntityID)
			}
			changed = true
			continue
		}
		if e.Type == "workspace.deleted" {
			for id, entry := range a.entries {
				if entry.WorkspaceID == e.EntityID {
					delete(a.entries, id)
					changed = true
				}
			}
			continue
		}
		kind, ok := m17Kinds[e.Type]
		if !ok || !m17Agents[e.Actor] {
			continue
		}
		if at, ok := a.gone[e.EntityID]; ok && at >= e.Timestamp {
			continue
		}
		if before, ok := a.entries[e.EntityID]; ok && before.At >= e.Timestamp {
			continue
		}
		a.entries[e.EntityID] = m17Artifact{ID: e.EntityID, Kind: kind, Title: e.EntityName, WorkspaceID: e.WorkspaceID, WorkspaceName: e.WorkspaceName, At: e.Timestamp}
		changed = true
	}
	if changed {
		a.version++
		a.dirty = true
	}
}

// m17Seen is bar-seen.ts · markSeen.
func (s *Store) m17Seen(id string, at float64) {
	a := s.m17art()
	if held, ok := a.book[id]; ok && held >= at {
		return
	}
	a.book[id] = at
	a.version++
	a.dirty = true
}

// m17InboxOf is hitl-artifacts.ts · artifactInbox for this machine (the canvas
// retired, so nothing is on it): what an agent changed that no one has looked
// at, newest first. workspaces: id → the workspace is this machine's and not served.
func m17InboxOf(entries []m17Artifact, book map[string]float64, cutoff *float64, workspaces map[string]bool, here string) []m17Artifact {
	if cutoff == nil {
		return []m17Artifact{}
	}
	out := []m17Artifact{}
	for _, e := range entries {
		if !workspaces[e.WorkspaceID] || e.WorkspaceID == here {
			continue
		}
		floor := *cutoff
		if seen, ok := book[e.ID]; ok && seen > floor {
			floor = seen
		}
		if e.At > floor {
			out = append(out, e)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At > out[j].At })
	return out
}

// m17ArtifactInbox is m17InboxOf over the store's own workspaces and book.
func (s *Store) m17ArtifactInbox() []m17Artifact {
	a := s.m17art()
	names := map[string]bool{}
	for _, ws := range s.localWorkspaces() {
		names[ws.ID] = true
	}
	here := ""
	if front := s.frontWorkspace(); front != nil {
		here = front.ID
	}
	all := make([]m17Artifact, 0, len(a.entries))
	for _, e := range a.entries {
		all = append(all, e)
	}
	return m17InboxOf(all, a.book, a.cutoff, names, here)
}

func (s *Store) workspaceByID(id string) *FleetWorkspace {
	for _, ws := range s.localWorkspaces() {
		if ws.ID == id {
			w := ws
			return &w
		}
	}
	return nil
}

// m17BarVisible is whether the bar's groups are on show at all (BarGroups.tsx is
// mounted with the bar): not under a sheet, the lock screen or the first run.
func (s *Store) m17BarVisible() bool {
	if s.full != "" || s.item != "" || s.board != nil || s.inspector != nil || s.wall != nil || s.creating != nil ||
		s.directories != nil || s.skinSheet || s.teams.open() || s.firstShowing() || s.account.sheet != nil {
		return false
	}
	return !(s.account.status.Locked && s.account.status.Username != "")
}

// m17ArtifactsStart boots the log once and keeps following it (useArtifacts),
// while a bar is on show: its one read is not made behind a sheet.
func (s *Store) m17ArtifactsStart() {
	if !s.m17BarVisible() {
		return
	}
	a := s.m17art()
	if a.started {
		return
	}
	src, ok := s.src.(source.EventQuery)
	if !ok {
		return
	}
	a.started, a.alive = true, true
	go s.m17ArtifactsBoot(src, 0)
}

func (s *Store) m17ArtifactsBoot(src source.EventQuery, round int) {
	ask := func(query map[string]any) ([]m17LogEvent, error) {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		rows, err := src.QueryEvents(ctx, query)
		if err != nil {
			return nil, err
		}
		var out []m17LogEvent
		for _, raw := range rows {
			if e, ok := m17AsLogEvent(raw); ok {
				out = append(out, e)
			}
		}
		return out, nil
	}
	changes, err := ask(map[string]any{"types": strings4(m17ArtifactTypes), "limitPerType": m17BootLimit})
	if err != nil {
		s.m17RetryBoot(src, round)
		return
	}
	oldest := math.Inf(1)
	for _, e := range changes {
		oldest = math.Min(oldest, e.Timestamp)
	}
	var ends []m17LogEvent
	if !math.IsInf(oldest, 1) {
		ends, _ = ask(map[string]any{"types": strings4(m17EndingTypes), "since": oldest})
	}
	s.update(func() {
		a := s.m17art()
		if !a.alive {
			return
		}
		s.m17Fold(append(changes, ends...))
		newest := 0.0
		for _, e := range changes {
			newest = math.Max(newest, e.Timestamp)
		}
		a.booted, a.ready = true, true
		if a.cutoff == nil {
			at := newest
			if a.liveFirst != 0 && a.liveFirst > 0 {
				at = math.Min(newest, a.liveFirst-1)
			}
			a.cutoff = &at
		}
	})
}

func (s *Store) m17RetryBoot(src source.EventQuery, round int) {
	s.wakeAfter(m17BootRetry)
	s.m17.art.booting = false
	go func() {
		time.Sleep(m17BootRetry)
		if s.m17.art.alive {
			s.m17ArtifactsBoot(src, round+1)
		}
	}()
}

// strings4 splits a comma list, for a query's types.
func strings4(list string) []string {
	var out []string
	start := 0
	for i := 0; i <= len(list); i++ {
		if i == len(list) || list[i] == ',' {
			out = append(out, list[start:i])
			start = i + 1
		}
	}
	return out
}

// m17Event is one change from the shell's event:new, folded live.
func (s *Store) m17Event(raw json.RawMessage) {
	e, ok := m17AsLogEvent(raw)
	if !ok {
		return
	}
	s.update(func() {
		a := s.m17art()
		if !a.alive {
			return
		}
		if !a.booted {
			if _, known := m17Kinds[e.Type]; known && (a.liveFirst == 0 || e.Timestamp < a.liveFirst) {
				a.liveFirst = e.Timestamp
			}
		}
		s.m17Fold([]m17LogEvent{e})
	})
}

// m17Since is bar-inbox.ts · sinceWord.
func m17Since(at *float64, now float64) string {
	if at == nil {
		return "new"
	}
	min := math.Floor(math.Max(0, now-*at) / 60000)
	if min < 1 {
		return "new · just now"
	}
	if min < 60 {
		return "new · " + jsNum(min) + " m ago"
	}
	h := math.Floor(min / 60)
	if h < 24 {
		return "new · " + jsNum(h) + " h ago"
	}
	return "new · " + jsNum(math.Floor(h/24)) + " d ago"
}
