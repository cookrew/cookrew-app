package app

import (
	"fmt"
	"strings"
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

func itemsShown(tt *ui.Tester) int {
	n := 0
	for _, s := range tt.Texts() {
		if strings.HasPrefix(s, "Item ") {
			n++
		}
	}
	return n / 2 // a card's title and its caption
}

// A workspace of 300 things scrolls, and only the rows in sight are built.
func TestBigArtifactsScrollAndCull(t *testing.T) {
	s := bigWorkspace()
	tt := ui.NewTester(s.View, 1180, 760)
	shown := itemsShown(tt)
	if shown == 0 || shown > 30 {
		t.Fatalf("%d of 300 things built at the top; want a few rows' worth", shown)
	}
	// Newest first (zoom-model.ts): the last made is at the top, the first is far below.
	if !tt.HasText("Item 299") || tt.HasText("Item 000") {
		t.Fatalf("the top does not show the newest first")
	}
	for i := 0; i < 40; i++ {
		tt.Scroll(590, 400, 0, 2000)
	}
	tt.Frame()
	if s.thumbScroll.Y <= 0 {
		t.Fatalf("the grid did not scroll")
	}
	if tt.HasText("Item 299") || !tt.HasText("Item 000") {
		t.Errorf("scrolled to the end: the top row is still built, or the last one is not")
	}
	t.Logf("%d things built at a time, scrolled to %.0f of %.0f", shown, s.thumbScroll.Y, s.thumbScroll.MaxY)
}

// One frame of each rest stop on the owner's size of workspace.
func BenchmarkStops(b *testing.B) {
	for _, st := range []struct {
		name string
		stop Stop
	}{{"workspaces", StopWorkspaces}, {"agents", StopAgents}, {"artifacts", StopArtifacts}} {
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
	}{{"workspaces", StopWorkspaces}, {"agents", StopAgents}, {"artifacts", StopArtifacts}} {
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
