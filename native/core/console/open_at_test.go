package console

import "testing"

// TestRuntimeOpenAt is console-runtime.ts · open: an item opens on the items side; an
// agent wins over an item and opens in full; neither stands without a workspace.
func TestRuntimeOpenAt(t *testing.T) {
	const m = "1f2e3d4c-5b6a-8798-a9b0-c1d2e3f40516"
	cases := []struct {
		ws, side, agent, item string
		want                  Route
	}{
		{"w1", "agents", "", "b1", Route{Kind: "machine", Machine: m, Workspace: "w1", Side: "items", Item: "b1"}},
		{"w1", "items", "a1", "b1", Route{Kind: "machine", Machine: m, Workspace: "w1", Agent: "a1", Side: "agents", Full: true}},
		{"", "items", "a1", "b1", Route{Kind: "machine", Machine: m, Side: "agents"}},
		{"w1", "items", "", "", Route{Kind: "machine", Machine: m, Workspace: "w1", Side: "items"}},
		{"w1", "", "", "", Route{Kind: "machine", Machine: m, Workspace: "w1", Side: "agents"}},
	}
	for _, tc := range cases {
		router := NewMemRouter(DevicesRoute)
		c := New(Platform{Config: Config{APIOrigin: "http://127.0.0.1:1", AuthOrigin: "http://127.0.0.1:2"}, Kept: &MemKV{}, Pending: &MemKV{}, Devices: &MemDevices{}, Router: router})
		c.Runtime.OpenAt(m, tc.ws, tc.side, tc.agent, tc.item)
		if got := router.Get(); got != tc.want {
			t.Errorf("OpenAt(%q,%q,%q,%q) = %+v, want %+v", tc.ws, tc.side, tc.agent, tc.item, got, tc.want)
		}
	}
}
