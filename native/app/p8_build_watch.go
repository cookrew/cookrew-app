package app

import "encoding/json"

// THE PHONE PAGE'S BUILD (build-watch.ts · watchBuild, machine-session.ts). The
// machine says the build it serves as the stream opens and whenever it changes;
// the first is the page's own, a different one makes the page stale, and a stale
// page reloads the next time it comes into view — never under the owner's hands.
type buildWatch struct {
	mine  string
	stale bool
}

// saw is onBuild: an id that is no non-empty string is no build.
func (w *buildWatch) saw(raw json.RawMessage) {
	var id string
	if len(raw) == 0 || raw[0] != '"' || json.Unmarshal(raw, &id) != nil || id == "" {
		return
	}
	if w.mine == "" {
		w.mine = id
		return
	}
	if id != w.mine {
		w.stale = true
	}
}

// reloadOnSight is onVisibility: whether the page coming into view reloads (a phone page only).
func (s *Store) reloadOnSight() bool { return s.PhonePage && s.builds.stale }
