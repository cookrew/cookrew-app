package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A dead sandbox's line says since when it was last heard from.
func TestNotRespondingWords(t *testing.T) {
	now := time.Date(2026, 12, 20, 17, 30, 0, 0, time.Local)
	today := float64(time.Date(2026, 12, 20, 14, 46, 0, 0, time.Local).UnixMilli())
	if got := notRespondingWords(today, now); got != "Not responding since 14:46. Remove it and start a new one." {
		t.Fatalf("today: %q", got)
	}
	yesterday := float64(time.Date(2026, 12, 19, 9, 5, 0, 0, time.Local).UnixMilli())
	if got := notRespondingWords(yesterday, now); !strings.HasPrefix(got, "Not responding since Dec 19 09:05.") {
		t.Fatalf("yesterday: %q", got)
	}
	if got := notRespondingWords(0, now); !strings.HasPrefix(got, "Not responding.") {
		t.Fatalf("unknown: %q", got)
	}
	m := Machine{ID: "sbx", Name: "Sandbox 1", sandboxDevice: true, lastSeen: today}
	if !strings.HasPrefix(m.Says(), "Not responding since") {
		t.Fatalf("a dead sandbox says %q (it said to open Cookrew on it)", m.Says())
	}
	if (&Machine{ID: "mac", Name: "Far Mac"}).Says() != "Open Cookrew on Far Mac." {
		t.Fatal("an offline computer's words changed")
	}
}

// A Ready order whose device stopped answering (owner 12-20, L455): its line is tagged
// not responding with since when, not recommended; no Share, no way in; Remove one press.
func TestDockDeadSandboxReadsAsNotResponding(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	s.Clouds = stubClouds{}
	var far *Machine
	for i := range s.Machines {
		if !s.Machines[i].Local {
			far = &s.Machines[i]
		}
	}
	if far == nil {
		t.Skip("the demo fleet has no other machine")
	}
	far.sandboxDevice, far.Online, far.Snapshot = true, false, nil
	far.lastSeen = float64(time.Now().Add(-40 * time.Minute).UnixMilli())
	p, _ := s.sandboxes()
	id := far.ID
	p.orders = []sandboxOrder{{ID: "o-dead", Name: far.nameOf(), State: "ready", DeviceID: &id}}
	s.adock.open = true
	r.settle()
	if !tt.HasText("NOT RESPONDING") || tt.HasText("RECOMMENDED") {
		t.Fatalf("tags: %q", tt.Texts())
	}
	said := false
	for _, x := range tt.Texts() {
		said = said || strings.HasPrefix(x, "Not responding since ")
	}
	if !said {
		t.Fatalf("no since-when: %q", tt.Texts())
	}
	if _, ok := tt.Access("Open " + far.nameOf()); ok {
		t.Fatal("a dead sandbox offers a way in")
	}
	if _, ok := tt.Access("Share"); ok {
		t.Fatal("a dead sandbox offers Share")
	}
	if _, ok := tt.Access("Remove"); !ok {
		t.Fatalf("no Remove: %q", tt.Texts())
	}
	if dir := os.Getenv("COOKREW_SHOT_DIR"); dir != "" {
		writePNG(t, filepath.Join(dir, "dock-dead-sandbox.png"), ui.Render(s.View, 1400, 900, 2))
	}
}
