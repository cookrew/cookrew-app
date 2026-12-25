package app

import "encoding/json"

// A PAGE AND THE PHONE APP KEEP THE PANE TOO (owner 12-25: the ways in are one UI). A desk's
// window keeps each workspace's artifact pane (hidden, its width, its order) in its prefs file
// (shell_state.go · cookrew.agents-rail), a machine entered in it under that machine's name.
// A console's store has no prefs file, so the pinned card stood beside the conversation again
// on every load of the page and every return to a machine, hidden or not. It keeps the same
// map with what the page or the phone keeps (localStorage, the app's file), a machine at a time.

// paneKeptKey is where machine id's panes are kept on this page or phone.
func paneKeptKey(id string) string { return "cookrew.agents-rail:" + id }

// keptPanes is machine id's panes as this page or phone kept them; nil when it kept none.
func keptPanes(kept keptKV, id string) map[string]panePref {
	if kept == nil || id == "" {
		return nil
	}
	raw, ok := kept.Get(paneKeptKey(id))
	if !ok {
		return nil
	}
	var prefs map[string]panePref
	if json.Unmarshal([]byte(raw), &prefs) != nil {
		return nil
	}
	return prefs
}

// keepPanes writes the store's panes where a store with no prefs file keeps things.
func (s *Store) keepPanes() {
	if s.Kept == nil || s.MachineID == "" {
		return
	}
	raw, err := json.Marshal(s.pane.prefs)
	if err != nil {
		return
	}
	_ = s.Kept.Set(paneKeptKey(s.MachineID), string(raw))
}
