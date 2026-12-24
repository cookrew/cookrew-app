package app

import "math"

// THE SHELF'S ORDER IN TIME (owner 12-25: 按最后修改/查看排列，由近及远): an artifact stands by the
// later of its last change, whoever made it, and the last time it was looked at. The machine's
// activity log has both: a change's row, and the read mark a look leaves (hitl.read).

const (
	touchTypes = m17ArtifactTypes + ",hitl.read"
	touchLimit = 2000
)

var touchKinds = func() map[string]bool {
	out := map[string]bool{}
	for _, t := range strings4(touchTypes) {
		out[t] = true
	}
	return out
}()

// touchFold keeps the newest touch of each card in these rows.
func (s *Store) touchFold(events []m17LogEvent) {
	a := s.m17art()
	if a.touched == nil {
		a.touched = map[string]float64{}
	}
	for _, e := range events {
		if touchKinds[e.Type] && e.EntityID != "" && e.Timestamp > a.touched[e.EntityID] {
			a.touched[e.EntityID] = e.Timestamp
		}
	}
}

// touchedAt is when a card was last changed or looked at, 0 unknown.
func (s *Store) touchedAt(id string) float64 {
	a := s.m17art()
	return max(a.touched[id], a.entries[id].At)
}

// itemViewed is a look at an artifact: its news is read, and the look is kept in the machine's log
// as the owner's read mark up to the change it showed, also when that one was read before.
func (s *Store) itemViewed(id string) {
	a := s.m17art()
	if a.touched == nil {
		a.touched = map[string]float64{}
	}
	a.touched[id] = nowMs()
	// Never past the change known here: a later one is news still.
	at := math.Max(a.entries[id].At, hitlItemSeenAt(a.hitl, id))
	s.m17Marks([]hitlMark{hitlMarkRead("item", id, math.Max(0, at))})
}
