package app

import (
	"context"
	"encoding/json"
	"log"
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
	// Details is the row's metadata as the log keeps it (a JSON string; the HITL book's marks).
	Details string `json:"-"`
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
	// hitl is the machine's HITL book as its rows say (m17_hitl_book.go), and cutoff its
	// starting point (GET /api/hitl/cutoff): changes at or before it are not news.
	hitl    hitlBook
	cutoff  *float64
	version uint64
	dirty   bool
	// touched is when each card was last changed, by anyone, or looked at (shelf_recent.go).
	touched map[string]float64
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
		a.entries, a.gone = map[string]m17Artifact{}, map[string]float64{}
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
	// details is optional: a row without one (or with another shape) is still a row.
	_ = json.Unmarshal(probe["details"], &e.Details)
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

// m17Seen is a look at an artifact up to the change at `at`: folded here at
// once (bar-seen.ts · markSeen, forward only) and written to the machine as
// the owner's read mark, so every surface and the next run agree.
func (s *Store) m17Seen(id string, at float64) {
	if hitlItemSeenAt(s.m17art().hitl, id) >= at {
		return
	}
	s.m17Marks([]hitlMark{hitlMarkRead("item", id, at)})
}

// m17Marks folds the owner's marks into this machine's book and writes them there.
func (s *Store) m17Marks(marks []hitlMark) {
	a := s.m17art()
	if book, changed := hitlFold(a.hitl, hitlRowsOfMarks(marks)); changed {
		a.hitl = book
		a.version++
		a.dirty = true
	}
	s.m17WriteMarks(marks)
}

// m17WriteMarks sends marks to this machine (POST /api/hitl/marks, the shell's hitl:marks).
func (s *Store) m17WriteMarks(marks []hitlMark) {
	src, ok := s.src.(source.HitlBook)
	if !ok || s.ctx == nil || len(marks) == 0 {
		return
	}
	for start := 0; start < len(marks); start += hitlMarksMax {
		chunk := marks[start:min(len(marks), start+hitlMarksMax)]
		wire := make([]map[string]any, 0, len(chunk))
		for _, m := range chunk {
			wire = append(wire, m.wire())
		}
		go func() {
			ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
			defer cancel()
			if err := src.HitlMarks(ctx, wire); err != nil && s.ctx.Err() == nil {
				// Held here for this run; the machine will not have it after a restart.
				log.Printf("cookrew: the HITL marks were not written: %v", err)
			}
		}()
	}
}

// m17TurnSeen reads an agent's reply on this machine's tracker (turnSeen).
func (s *Store) m17TurnSeen(id string) {
	src, ok := s.src.(source.HitlBook)
	if !ok || s.ctx == nil || id == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		if err := src.TurnSeen(ctx, id); err != nil && s.ctx.Err() == nil {
			log.Printf("cookrew: the reply was not marked read: %v", err)
		}
	}()
}

// m17InboxOf is hitl-artifacts.ts · artifactInbox: what an agent changed that
// no one has looked at nor put off until now, newest first. workspaces: id →
// the workspace is this machine's and not served; here the open workspace;
// onCanvas what is on it (on the open canvas it is HERE, whatever workspace
// the log named).
func m17InboxOf(entries []m17Artifact, book hitlBook, cutoff *float64, workspaces map[string]bool, here string, onCanvas map[string]bool, now float64) []m17Artifact {
	if cutoff == nil {
		return []m17Artifact{}
	}
	out := []m17Artifact{}
	for _, e := range entries {
		on := onCanvas[e.ID]
		ws := e.WorkspaceID
		if on {
			ws = here
		}
		if ws == "" || !workspaces[ws] {
			continue
		}
		if !on && e.WorkspaceID == here {
			continue
		}
		if e.At > math.Max(*cutoff, hitlItemSeenAt(book, e.ID)) && !hitlItemSnoozed(book, e.ID, e.At, now) {
			out = append(out, e)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At > out[j].At })
	return out
}

// m17OnCanvas is what the open workspace holds: its loose pages and its crew's.
func (s *Store) m17OnCanvas(front *FleetWorkspace) map[string]bool {
	on := map[string]bool{}
	if front == nil {
		return on
	}
	for _, at := range front.Loose {
		on[at.ID] = true
	}
	for _, a := range front.Agents {
		for _, at := range a.Attachments {
			on[at.ID] = true
		}
	}
	return on
}

// m17ArtifactInbox is m17InboxOf over the store's own workspaces and book.
func (s *Store) m17ArtifactInbox() []m17Artifact {
	a := s.m17art()
	names := map[string]bool{}
	for _, ws := range s.localWorkspaces() {
		names[ws.ID] = !ws.Served
	}
	here := ""
	front := s.frontWorkspace()
	if front != nil {
		here = front.ID
	}
	all := make([]m17Artifact, 0, len(a.entries))
	for _, e := range a.entries {
		all = append(all, e)
	}
	return m17InboxOf(all, a.hitl, a.cutoff, names, here, s.m17OnCanvas(front), nowMs())
}

// m17BarVisible is whether the bar's groups are on show at all (BarGroups.tsx is
// mounted with the bar): not under a sheet, the lock screen or the first run.
func (s *Store) m17BarVisible() bool {
	if s.full != "" || s.item != "" || s.board != nil || s.inspector != nil || s.wall != nil || s.renaming != nil || s.creating != nil ||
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
	// The machine's one starting point, shared by every surface and kept across runs,
	// and its book folded there (old dismissed waits included, past the boot's window).
	machineCutoff, hasCutoff := s.m17MachineCutoff()
	bookRows := s.m17MachineBook()
	// When each card was last touched, further back than the changes above: the Shelf's order only,
	// never the capsule's news. A machine that does not know the question leaves those above.
	touches, _ := ask(map[string]any{"types": strings4(touchTypes), "latestPerEntity": true, "limit": touchLimit})
	s.update(func() {
		a := s.m17art()
		if !a.alive {
			return
		}
		s.touchFold(changes)
		s.touchFold(touches)
		rows := append(changes, ends...)
		s.m17Fold(rows)
		s.m17FoldBook(rows)
		if book, changed := hitlFold(a.hitl, bookRows); changed {
			a.hitl = book
			a.version++
			a.dirty = true
		}
		newest := 0.0
		for _, e := range changes {
			newest = math.Max(newest, e.Timestamp)
		}
		a.booted, a.ready = true, true
		if hasCutoff {
			a.cutoff = &machineCutoff
		} else if a.cutoff == nil {
			// A machine without the book (an older one): this run's own starting point.
			at := newest
			if a.liveFirst != 0 && a.liveFirst > 0 {
				at = math.Min(newest, a.liveFirst-1)
			}
			a.cutoff = &at
		}
	})
}

// m17MachineCutoff asks the machine for its starting point (GET /api/hitl/cutoff).
func (s *Store) m17MachineCutoff() (float64, bool) {
	src, ok := s.src.(source.HitlBook)
	if !ok {
		return 0, false
	}
	ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
	defer cancel()
	at, err := src.HitlCutoff(ctx)
	if err != nil {
		if s.ctx.Err() == nil {
			log.Printf("cookrew: no HITL starting point from the machine, this run keeps its own: %v", err)
		}
		return 0, false
	}
	return at, true
}

// m17MachineBook reads this machine's book (GET /api/hitl/book): nil from one without it.
func (s *Store) m17MachineBook() []hitlRow {
	src, ok := s.src.(source.HitlBook)
	if !ok {
		return nil
	}
	ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
	defer cancel()
	raw, err := src.ReadHitlBook(ctx)
	if err != nil {
		if s.ctx.Err() == nil {
			log.Printf("cookrew: no HITL book from the machine, only its live rows count: %v", err)
		}
		return nil
	}
	_, rows, _ := hitlBookAnswer(raw)
	return rows
}

// m17FoldBook folds log rows into this machine's HITL book.
func (s *Store) m17FoldBook(events []m17LogEvent) {
	a := s.m17art()
	rows := make([]hitlRow, 0, len(events))
	for _, e := range events {
		rows = append(rows, hitlRowOf(e))
	}
	if book, changed := hitlFold(a.hitl, rows); changed {
		a.hitl = book
		a.version++
		a.dirty = true
	}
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
		s.touchFold([]m17LogEvent{e})
		s.m17Fold([]m17LogEvent{e})
		s.m17FoldBook([]m17LogEvent{e})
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
