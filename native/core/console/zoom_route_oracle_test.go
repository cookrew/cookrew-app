package console

import (
	"math/rand"
	"testing"
)

// The console's address and its zoom (console-router.ts · routeOfZoom, zoomOfRoute) against the TS.
func TestZoomRouteAgainstTS(t *testing.T) {
	o := newOracle(t)
	r := rand.New(rand.NewSource(14))
	vs := []float64{-2, -1.999, -1.9989, -1.5, -1, -0.75, -0.5, -0.49, -0.01, 0, 0.3, 1, 1.49, 1.5, 2, 2.4}
	for i := 0; i < 2000; i++ {
		z := ZoomPlace{Dir: pick(r, "agents", "items"), V: vs[r.Intn(len(vs))], Agent: pick(r, "", "a1", rstr(r, 3))}
		machine, ws := pick(r, someIDs...), pick(r, "", "w1", rstr(r, 3))
		zj := map[string]any{"dir": z.Dir, "v": z.V, "agent": nil}
		if z.Agent != "" {
			zj["agent"] = z.Agent
		}
		var wsj any
		if ws != "" {
			wsj = ws
		}
		got := routeJSON(RouteOfZoom(z, machine, ws))
		if want := o.ask("routeOfZoom", zj, machine, wsj); !same(got, want) {
			t.Fatalf("routeOfZoom(%+v, %q, %q) = %s, TS %s", z, machine, ws, got, want)
		}
		rt := Route{Kind: "machine", Machine: machine, Workspace: ws, Agent: pick(r, "", "a1", rstr(r, 2)), Side: pick(r, "agents", "items")}
		place := ZoomOfRoute(rt)
		pj := map[string]any{"dir": place.Dir, "v": place.V, "agent": nil}
		if place.Agent != "" {
			pj["agent"] = place.Agent
		}
		if want := o.ask("zoomOfRoute", routeJSON(rt)); !same(asJSON(pj), want) {
			t.Fatalf("zoomOfRoute(%s) = %v, TS %s", routeJSON(rt), pj, want)
		}
	}
}
