package app

import "github.com/cookrew/cookrew-app/native/core/console"

// The console's address and the machine's view in step (console/zoom-sync.ts,
// ConsoleMachine.tsx): an address inside a machine puts the view on its level,
// and the view, as it moves, writes its address — the devices stop being the
// way out of the machine, back to the account's.

// zoomOfStore is the store's place as console-router.ts · ZoomPlace reads one.
func zoomOfStore(s *Store) console.ZoomPlace {
	switch {
	case s.stop == StopDevices:
		return console.ZoomPlace{Dir: "agents", V: -2}
	case s.stop == StopWorkspaces:
		return console.ZoomPlace{Dir: "agents", V: -1}
	case s.stop == StopArtifacts:
		return console.ZoomPlace{Dir: "items", V: 0}
	case s.full != "":
		return console.ZoomPlace{Dir: "agents", V: 2, Agent: s.full}
	case s.card != "":
		return console.ZoomPlace{Dir: "agents", V: 2, Agent: s.card}
	}
	return console.ZoomPlace{Dir: "agents", V: 1}
}

// applyRoute is zoom-sync.ts · applyRouteToZoom on the machine in scope.
func (a *ConsoleApp) applyRoute(machine string, route console.Route) {
	st := a.machine
	if st == nil || route.Kind != "machine" || route.Machine != machine {
		return
	}
	moved := false // to another workspace than the one shown
	if route.Workspace != "" {
		shown := st.open
		if shown == "" {
			shown = st.paneWorkspace() // none chosen: the front one, once the machine said which
		}
		moved = shown != route.Workspace
		st.open = route.Workspace
	}
	// A face pressed twice on the devices level, or a notification: that agent in full.
	if route.Full && route.Workspace != "" && route.Agent != "" {
		st.openFull(route.Agent)
		return
	}
	// A notification of an artifact an agent made or changed: that artifact's card. The agent
	// in full stays by it (artifact_pane.go), unless it is the workspace left behind's.
	if route.Item != "" && route.Workspace != "" {
		if moved {
			st.openFull("")
		}
		st.openItem(route.Item)
		return
	}
	place := console.ZoomOfRoute(route)
	switch {
	case place.V < 0:
		st.goStop(StopWorkspaces)
	case place.Dir == "items":
		st.goStop(StopArtifacts)
	default:
		st.goStop(StopAgents)
	}
	st.card, st.focus = place.Agent, place.Agent
}

// routeOfView is followZoom's write: the address of where the view stands, when
// it is not the one already written.
func (a *ConsoleApp) routeOfView() (console.Route, bool) {
	st := a.machine
	here := a.C.Router.Get()
	// Another machine was chosen on this one's canvas: its address stands.
	if st == nil || (here.Kind == "machine" && here.Machine != a.inScope) {
		return console.Route{}, false
	}
	zoom := zoomOfStore(st)
	workspace := ""
	if m := st.localMachine(); m != nil && m.Snapshot != nil {
		if ws := st.openWorkspace(); ws != nil {
			workspace = ws.ID
		}
	}
	// Until the machine says which workspace the view is on, the address it was entered at stands.
	if workspace == "" && here.Kind == "machine" && here.Workspace != "" && zoom.V > -1.5 {
		return console.Route{}, false
	}
	next := console.RouteOfZoom(zoom, a.inScope, workspace)
	if sameRoute(next, here) || sameRoute(next, a.wrote) {
		return console.Route{}, false
	}
	return next, true
}

func sameRoute(x, y console.Route) bool {
	return x.Kind == y.Kind && x.Machine == y.Machine && x.Workspace == y.Workspace && x.Agent == y.Agent &&
		(x.Kind != "machine" || x.Side == y.Side) && !y.Full && y.Item == ""
}
