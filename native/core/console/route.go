package console

import (
	"net/url"
	"regexp"
	"strings"
)

// Route is where the console's address says the page is (console-route.ts).
type Route struct {
	// Kind: "devices", "machine", "auth-complete" or "invite" (a room's invite link).
	Kind string `json:"kind"`
	// SelectedSandbox: on devices, the shared sandbox ?sandbox= names (a machine id).
	SelectedSandbox string `json:"selectedSandbox,omitempty"`
	Machine         string `json:"machine,omitempty"`
	Workspace       string `json:"workspace,omitempty"`
	Agent           string `json:"agent,omitempty"`
	// Side: "agents" or "items" (a machine route).
	Side string `json:"side,omitempty"`
	Full bool   `json:"full,omitempty"`
	Item string `json:"item,omitempty"`
	// Back from the auth host: each null when absent (HasCode etc.).
	Code, State, Error          string `json:"-"`
	HasCode, HasState, HasError bool   `json:"-"`
}

// DevicesRoute is the account's machines.
var DevicesRoute = Route{Kind: "devices"}

// InviteRoute is a room's invite link (console-route.ts · INVITE_ROUTE): the
// token is never part of it, the address stays /invite.
var InviteRoute = Route{Kind: "invite"}

var (
	machineID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	plainID   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// IsMachineID is shared/machine-relay.ts · isMachineId.
func IsMachineID(s string) bool { return machineID.MatchString(s) }

func query(search string) url.Values { return SearchParams(search) }

func get(q url.Values, k string) (string, bool) {
	v, ok := q[k]
	if !ok || len(v) == 0 {
		return "", false
	}
	return v[0], true
}

// ParseRoute is console-route.ts · parseConsoleRoute.
func ParseRoute(pathname, search string) Route {
	var parts []string
	for _, p := range strings.Split(pathname, "/") {
		if p != "" {
			parts = append(parts, p)
		}
	}
	at := func(i int) string {
		if i < len(parts) {
			return parts[i]
		}
		return ""
	}
	if len(parts) == 2 && parts[0] == "auth" && parts[1] == "complete" {
		q := query(search)
		r := Route{Kind: "auth-complete"}
		r.Code, r.HasCode = get(q, "code")
		r.State, r.HasState = get(q, "state")
		r.Error, r.HasError = get(q, "error")
		return r
	}
	// /invite and /invite/<token>: whatever follows is the token's, never the route's.
	if at(0) == "invite" && len(parts) <= 2 {
		return InviteRoute
	}
	if len(parts) == 0 {
		if id, ok := get(query(search), "sandbox"); ok && IsMachineID(id) {
			return Route{Kind: "devices", SelectedSandbox: id}
		}
		return DevicesRoute
	}
	if at(0) != "d" || !IsMachineID(strings.ToLower(at(1))) {
		return DevicesRoute
	}
	machine := strings.ToLower(parts[1])
	if len(parts) == 2 {
		return Route{Kind: "machine", Machine: machine, Side: "agents"}
	}
	if parts[2] != "w" || !plainID.MatchString(at(3)) {
		return DevicesRoute
	}
	ws := parts[3]
	if len(parts) == 4 {
		q := query(search)
		side := "agents"
		if s, _ := get(q, "side"); s == "items" {
			side = "items"
		}
		r := Route{Kind: "machine", Machine: machine, Workspace: ws, Side: side}
		if item, ok := get(q, "item"); side == "items" && ok && plainID.MatchString(item) {
			r.Item = item
		}
		return r
	}
	if len(parts) != 6 || parts[4] != "a" || !plainID.MatchString(parts[5]) {
		return DevicesRoute
	}
	full, _ := get(query(search), "full")
	return Route{Kind: "machine", Machine: machine, Workspace: ws, Agent: parts[5], Side: "agents", Full: full == "1"}
}

// Path is console-route.ts · consoleRoutePath.
func (r Route) Path() string {
	if r.Kind == "devices" && r.SelectedSandbox != "" {
		return "/?sandbox=" + r.SelectedSandbox
	}
	if r.Kind == "invite" {
		return "/invite"
	}
	if r.Kind != "machine" {
		return "/"
	}
	base := "/d/" + r.Machine
	switch {
	case r.Workspace == "":
		return base
	case r.Agent != "":
		return base + "/w/" + r.Workspace + "/a/" + r.Agent
	case r.Side == "items":
		if r.Item != "" {
			return base + "/w/" + r.Workspace + "?side=items&item=" + r.Item
		}
		return base + "/w/" + r.Workspace + "?side=items"
	}
	return base + "/w/" + r.Workspace
}

// Out is one step out (console-route.ts · routeOut).
func (r Route) Out() Route {
	if r.Kind != "machine" {
		return DevicesRoute
	}
	if r.Agent != "" {
		r.Agent = ""
		return r
	}
	if r.Workspace != "" {
		// An artifact's full view backs out to its workspace's artifacts (console-route.ts · routeOut).
		if r.Item != "" {
			return Route{Kind: "machine", Machine: r.Machine, Workspace: r.Workspace, Side: "items"}
		}
		r.Workspace, r.Side = "", "agents"
		return r
	}
	return DevicesRoute
}

// jsSpace is what a JS regexp's \s matches.
const jsSpace = `\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`

var safePath = regexp.MustCompile(`^/[^` + jsSpace + `\\]*$`)

// SafeReturn is a path of this page to come back to, never a URL (console-session.ts · safeReturn).
func SafeReturn(path string) string {
	if safePath.MatchString(path) && !strings.HasPrefix(path, "//") && !strings.HasPrefix(path, "/auth/") {
		return path
	}
	return "/"
}

// ZoomPlace is console-router.ts · ZoomPlace: where the view stands inside a
// machine — its side ("agents" or "items"), its level v, and the agent the
// keys stand on ("" for none).
type ZoomPlace struct {
	Dir   string
	V     float64
	Agent string
}

// devicesStop is console-router.ts · DEVICES_STOP.
const devicesStop = -2

// RouteOfZoom is console-router.ts · routeOfZoom: the address of where the view
// stands. Between two stops it is the nearer; the devices stop is no level of a
// machine, it is the way out. A workspace is named only once the page knows
// which one the view is on ("" until then).
func RouteOfZoom(z ZoomPlace, machine, workspace string) Route {
	// Left only on arrival at the devices stop: a pinch on its way there has not left the machine.
	if z.V <= devicesStop+0.001 {
		return DevicesRoute
	}
	root := Route{Kind: "machine", Machine: machine, Side: "agents"}
	if workspace == "" {
		return root
	}
	if z.Dir == "items" {
		if z.V < -0.5 {
			return root
		}
		root.Workspace, root.Side = workspace, "items"
		return root
	}
	if z.V < 0 {
		return root
	}
	root.Workspace = workspace
	if z.V >= 1.5 && z.Agent != "" {
		root.Agent = z.Agent
	}
	return root
}

// ZoomOfRoute is console-router.ts · zoomOfRoute: where the view goes for an address inside a machine.
func ZoomOfRoute(r Route) ZoomPlace {
	switch {
	case r.Workspace == "":
		return ZoomPlace{Dir: "agents", V: -1}
	case r.Agent != "":
		return ZoomPlace{Dir: "agents", V: 2, Agent: r.Agent}
	case r.Side == "items":
		return ZoomPlace{Dir: "items", V: 0}
	}
	return ZoomPlace{Dir: "agents", V: 1}
}
