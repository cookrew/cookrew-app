package app

import (
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// bigWorkspace is the owner's size: 30 agents, 300 browsers and notes.
func bigWorkspace() *Store {
	ws := FleetWorkspace{ID: "big", Name: "Big", State: "focused"}
	for i := 0; i < 30; i++ {
		ws.Agents = append(ws.Agents, FleetAgent{ID: fmt.Sprintf("a%d", i), Name: fmt.Sprintf("Agent %d", i), Harness: "claude", Phase: []string{"idle", "thinking", "waiting", "replied"}[i%4], Orch: i == 0})
	}
	for i := 0; i < 300; i++ {
		kind := "browser"
		if i%5 == 0 {
			kind = "note"
		}
		ws.Loose = append(ws.Loose, FleetAttachment{ID: fmt.Sprintf("i%03d", i), Kind: kind, Title: fmt.Sprintf("Item %03d", i)})
	}
	ws.Counts = FleetCounts{Agents: 30, Browsers: 240, Notes: 60}
	snap := &FleetSnapshot{Workspaces: []FleetWorkspace{ws}}
	snap.Machine.Name = "Studio Mac"
	return &Store{Machines: []Machine{{ID: "m", Local: true, Online: true, Snapshot: snap}}, Skin: "ink", stop: StopArtifacts}
}

// One frame of each rest stop on the owner's size of workspace.
func BenchmarkStops(b *testing.B) {
	for _, st := range []struct {
		name string
		stop Stop
	}{{"workspaces", StopWorkspaces}, {"agents", StopAgents}} {
		b.Run(st.name, func(b *testing.B) {
			s := bigWorkspace()
			s.stop = st.stop
			tt := ui.NewTester(s.View, 1180, 760)
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				tt.Frame()
			}
		})
	}
}

// One frame of a finger panning on a phone (390×844), at each rest stop of the owner's size
// of workspace: what each refresh costs while the page follows the finger (owner 12-10).
func BenchmarkPhonePan(b *testing.B) {
	for _, st := range []struct {
		name string
		stop Stop
	}{{"workspaces", StopWorkspaces}, {"agents", StopAgents}} {
		b.Run(st.name, func(b *testing.B) {
			s := bigWorkspace()
			s.stop = st.stop
			tt := ui.NewTester(s.View, 390, 844)
			y, dir := float32(600), float32(-2)
			tt.FingerDown(195, y)
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if y += dir; y < 150 || y > 700 {
					dir = -dir
				}
				tt.FingerMove(195, y)
				tt.Advance(8 * time.Millisecond)
				tt.Frame()
			}
		})
	}
}
