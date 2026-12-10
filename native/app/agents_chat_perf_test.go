package app

import (
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// chatFeedStore is a busy chat: 60 agents holding replies and tools, plus artifacts, on one
// phone-sized page.
func chatFeedStore() *Store {
	ws := FleetWorkspace{ID: "chat", Name: "Chat", State: "focused"}
	for i := 0; i < 60; i++ {
		text := fmt.Sprintf("Task %d: review the change and say what it breaks in the release", i)
		reply := fmt.Sprintf("Reply %d: the pass is green; the one failing case is a stale fixture I listed in the notes.", i)
		tool := "Bash go test ./app -run Slip"
		phase := []string{"replied", "thinking", "waiting", "replied"}[i%4]
		since := float64(1000 + i)
		ws.Agents = append(ws.Agents, FleetAgent{
			ID: fmt.Sprintf("a%d", i), Name: fmt.Sprintf("Agent %d", i), Harness: "claude", Phase: phase,
			Task: &text, Reply: &reply, Status: &tool, PhaseSince: &since,
			Attachments: []FleetAttachment{{ID: fmt.Sprintf("art%d", i), Kind: "note", Title: fmt.Sprintf("Notes %d", i)}},
		})
	}
	ws.Counts = FleetCounts{Agents: 60, Notes: 60}
	snap := &FleetSnapshot{Workspaces: []FleetWorkspace{ws}}
	snap.Machine.Name = "Studio Mac"
	return &Store{Machines: []Machine{{ID: "m", Local: true, Online: true, Snapshot: snap}}, Skin: "ink", stop: StopAgents}
}

// BenchmarkChatPhonePan is one frame of a finger panning the chat feed on a portrait phone
// (390×844), 60 busy rows (owner 12-10: 滑动有点不跟手，连续滑动会卡).
func BenchmarkChatPhonePan(b *testing.B) {
	s := chatFeedStore()
	s.chatForce, s.shell.chatTour = true, "done"
	tt := ui.NewTester(s.View, 390, 844)
	for i := 0; i < 3; i++ {
		tt.Frame()
	}
	y, dir := float32(700), float32(-6)
	tt.FingerDown(195, y)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if y += dir; y < 120 || y > 760 {
			dir = -dir
		}
		tt.FingerMove(195, y)
		tt.Advance(8 * time.Millisecond)
		tt.Frame()
	}
}
