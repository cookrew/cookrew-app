package app

import "encoding/json"

// A PAGE AND THE PHONE APP KEEP THE PANE TOO (owner 12-25: the ways in are one UI). A desk's
// window keeps each workspace's artifact pane (hidden, its width, its order) in its prefs file
// (shell_state.go · cookrew.agents-rail), a machine entered in it under that machine's name.
// A store with no prefs file kept nothing, so the pinned card stood beside the conversation
// again on every load of a page and every return to a machine, hidden or not. Such a store
// keeps the same map with what the page or the phone keeps (localStorage, the app's file): a
// console a machine at a time, a member's room under its sandbox's id, a machine's own page
// for itself.

// paneKeptKey is where machine id's panes are kept; a machine's own page has no id to name.
func paneKeptKey(id string) string {
	if id == "" {
		return "cookrew.agents-rail"
	}
	return "cookrew.agents-rail:" + id
}

// KeepPanesIn keeps this store's artifact panes in kept, under machine id's name, and takes
// what was kept there: for a store with no prefs file. Before the store reads its machine.
func (s *Store) KeepPanesIn(kept keptKV, id string) {
	s.pane.kept, s.pane.keptKey = kept, paneKeptKey(id)
	if kept == nil {
		return
	}
	raw, ok := kept.Get(s.pane.keptKey)
	if !ok {
		return
	}
	var prefs map[string]panePref
	if json.Unmarshal([]byte(raw), &prefs) == nil {
		s.pane.prefs = prefs
	}
}

// keepPanes writes the store's panes where a store with no prefs file keeps them.
func (s *Store) keepPanes() {
	if s.pane.kept == nil {
		return
	}
	raw, err := json.Marshal(s.pane.prefs)
	if err != nil {
		return
	}
	_ = s.pane.kept.Set(s.pane.keptKey, string(raw))
}
