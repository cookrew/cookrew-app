package app

import (
	"encoding/json"
	"slices"
)

// A FAILED SANDBOX'S DISMISS LASTS. The registry keeps a failed order for a week
// and a user cannot end one (it is over already), so the orders list answers it
// on every read. The ids dismissed are kept where the host keeps things for good
// (the phone's Kept, the desktop's own file): a relaunch, or the phone entering a
// machine again (a new store each time), does not bring the row back.

// keptKV is lasting storage (console.KV's half that is used here).
type keptKV interface {
	Get(key string) (string, bool)
	Set(key, value string) error
}

// dismissedKey is where the dismissed order ids are kept.
const dismissedKey = "cookrew.sandboxes.dismissed"

// dismissedMax bounds the kept list; the registry lists 20 orders at most.
const dismissedMax = 64

// keptDismissed is the ids kept by an earlier run, none without storage.
func (s *Store) keptDismissed() []string {
	if s.Kept == nil {
		return nil
	}
	raw, ok := s.Kept.Get(dismissedKey)
	if !ok {
		return nil
	}
	var ids []string
	if json.Unmarshal([]byte(raw), &ids) != nil {
		return nil
	}
	return ids
}

// keepDismissed writes the ids for the next run.
func (s *Store) keepDismissed(ids []string) {
	if s.Kept == nil {
		return
	}
	if len(ids) > dismissedMax {
		ids = ids[len(ids)-dismissedMax:]
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return
	}
	_ = s.Kept.Set(dismissedKey, string(raw))
}

// dismissOrder takes a failed order's row away, now and for later runs.
func (s *Store) dismissOrder(p *sandboxPanel, id string) {
	if slices.Contains(p.dismissed, id) {
		return
	}
	p.dismissed = append(slices.Clone(p.dismissed), id)
	s.keepDismissed(p.dismissed)
}

// pruneDismissed forgets ids the registry no longer lists, so the kept list stays short.
func (s *Store) pruneDismissed(p *sandboxPanel, answered []sandboxOrder) {
	var still []string
	for _, id := range p.dismissed {
		if slices.ContainsFunc(answered, func(o sandboxOrder) bool { return o.ID == id }) {
			still = append(still, id)
		}
	}
	if len(still) == len(p.dismissed) {
		return
	}
	p.dismissed = still
	s.keepDismissed(still)
}
