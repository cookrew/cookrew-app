package app

import (
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestChatStationsKeepOneSeatAndOneArtifact(t *testing.T) {
	shared := FleetAttachment{ID: "walk", Title: "Sign-in walkthrough"}
	old, recent := 10.0, 20.0
	ws := &FleetWorkspace{Agents: []FleetAgent{
		{ID: "idle", Phase: "idle", PhaseSince: &old, Attachments: []FleetAttachment{shared}},
		{ID: "done", Phase: "replied", PhaseSince: &recent},
		{ID: "work", Phase: "thinking", PhaseSince: &old, Attachments: []FleetAttachment{shared}},
		{ID: "wait", Phase: "waiting", Attachments: []FleetAttachment{shared}},
	}}
	s := &Store{}
	got := s.chatStations(ws)
	if len(got.bench) != 1 || len(got.feed) != 2 || got.feed[0].ID != "work" || len(got.waiting) != 1 {
		t.Fatalf("stations: %+v", got)
	}
	arts := chatArtifacts(ws, got)
	if arts.total() != 1 || len(arts.byAgent["wait"]) != 1 {
		t.Fatalf("shared artifact has no unique home: %+v", arts)
	}
	s.chatReadAt = map[string]chatRead{"done": {recent, recent, 25}}
	got = s.chatStations(ws)
	if len(got.feed) != 1 || got.bench[0].ID != "done" {
		t.Fatalf("read agent should head the bench: %+v", got)
	}
	next := 30.0
	ws.Agents[1].PhaseSince = &next
	if !s.chatUnread(ws.Agents[1]) {
		t.Fatal("a read receipt hid a subsequent reply")
	}
	ws.Agents[2].Phase, ws.Agents[3].Phase = "idle", "idle"
	arts = chatArtifacts(ws, s.chatStations(ws))
	if len(arts.shelf) != 1 || arts.total() != 1 {
		t.Fatalf("artifact did not fall back to the shelf: %+v", arts)
	}
}

func TestChatPreviewAcrossWidths(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.chatForce = true
	settle(tt)
	if !tt.HasText("UNREAD REPLIES") || !tt.HasText("NEEDS YOU · 1") || !tt.HasText("BENCH · 1") {
		t.Fatalf("desktop stations missing: %q", tt.Texts())
	}
	if got := s.p6AgentFaces(); len(got) > 0 {
		for _, f := range got {
			if s.slipAgent(f.a.ID) != nil {
				t.Fatalf("agent %s has a second seat in the dock", f.a.ID)
			}
		}
	}
	must(t, tt.Click("Planner"))
	settle(tt)
	if !tt.HasText("Allow this edit to CHANGELOG.md?") {
		t.Fatalf("HITL question not selected: %q", tt.Texts())
	}
	save := func(name string) {
		t.Helper()
		dir := os.Getenv("CHAT_SHOT")
		if dir == "" {
			return
		}
		f, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, tt.Image()); err != nil {
			t.Fatal(err)
		}
	}
	save("desktop.png")
	tt.SetSize(390, 800)
	atRest(t, s, tt)
	if !tt.HasText("NEEDS YOU · 1") || !tt.HasText("BENCH · 1") {
		t.Fatalf("phone stations missing: %q", tt.Texts())
	}
	save("phone.png")
}
