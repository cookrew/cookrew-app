package app

import (
	"encoding/json"
	"math"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// A NOTIFICATION PRESSED (console-push.ts · routeOfOpenMessage, takePendingOpen,
// consoleLanding; console-wiring.ts; ConsoleMachine.tsx). The page's service
// worker says where a press goes — as a message while the page is open, or as a
// note in the page's caches when it was not — and the page goes there: the
// address first, then, when that machine is the one drawn, its workspace and
// the agent or artifact in full.

const (
	consoleOpenMessage  = "cookrew-open"
	consolePendingCache = "cookrew-pending-open"
	consolePendingKey   = "/__cookrew-pending-open"
	pendingFreshMs      = 2 * 60_000
)

type consoleRoute = console.Route

// openMessageRoute is routeOfOpenMessage: the route the worker's message names,
// nil for anything else (and where `new URL` would throw, as nothing lands then).
func openMessageRoute(data json.RawMessage) *console.Route {
	var m map[string]json.RawMessage
	if !strings.HasPrefix(strings.TrimLeft(string(data), " \t\r\n"), "{") || json.Unmarshal(data, &m) != nil {
		return nil
	}
	var typ, path string
	if !jsonString(m["type"], &typ) || typ != consoleOpenMessage || !jsonString(m["path"], &path) {
		return nil
	}
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return nil
	}
	u, ok := consoleRelative(path)
	if !ok {
		return nil
	}
	route := console.ParseRoute(u.path, u.query)
	if route.Kind == "auth-complete" {
		return nil
	}
	return &route
}

func jsonString(raw json.RawMessage, out *string) bool {
	return strings.HasPrefix(strings.TrimLeft(string(raw), " \t\r\n"), `"`) && json.Unmarshal(raw, out) == nil
}

// consoleRelative is `new URL(path, 'https://console.invalid')` for a path that
// starts with one "/": its tabs and newlines out first, after which two slashes
// (either way round) start a host of their own.
func consoleRelative(path string) (webURL, bool) {
	s := strings.Map(func(r rune) rune {
		if r == '\t' || r == '\n' || r == '\r' {
			return -1
		}
		return r
	}, strings.TrimRightFunc(path, isC0Space))
	if len(s) >= 2 && (s[1] == '/' || s[1] == '\\') {
		return parseWebURL("https:" + s)
	}
	return parseWebURL("https://console.invalid" + s)
}

// pendingRoute is takePendingOpen on the note the worker left: read once, and
// only while it is fresh.
func pendingRoute(note json.RawMessage, nowMs float64) *console.Route {
	var n map[string]json.RawMessage
	if !strings.HasPrefix(strings.TrimLeft(string(note), " \t\r\n"), "{") || json.Unmarshal(note, &n) != nil {
		return nil
	}
	t := strings.TrimSpace(string(n["at"]))
	var at float64
	if t == "" || !(t[0] == '-' || (t[0] >= '0' && t[0] <= '9')) || json.Unmarshal(n["at"], &at) != nil || math.IsInf(at, 0) {
		return nil
	}
	if nowMs-at > pendingFreshMs {
		return nil
	}
	path := n["path"]
	if path == nil {
		path = json.RawMessage("null")
	}
	msg, _ := json.Marshal(map[string]json.RawMessage{"type": json.RawMessage(`"` + consoleOpenMessage + `"`), "path": path})
	return openMessageRoute(msg)
}

// land is console-wiring.ts · land with ConsoleMachine.tsx's listener: the
// address goes to the route; the machine drawn, if it is the route's, goes to
// its level now (before the next frame writes its own address) and switches to
// its workspace behind it. A machine not yet drawn reads the address on its way in.
func (a *ConsoleApp) land(route console.Route) {
	a.C.Router.Go(route)
	st := a.machine
	if st == nil || route.Kind != "machine" || route.Machine != a.inScope {
		return
	}
	ws := route.Workspace
	switched := ws != "" && ws != st.List.ActiveID
	a.applyRoute(a.inScope, route)
	if switched {
		st.switchFront(ws)
	}
}
