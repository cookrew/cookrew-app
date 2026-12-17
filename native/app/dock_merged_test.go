package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// mergedDockWorld is the fixture crew with the merged dock on (TestMain turns it off).
func mergedDockWorld(t *testing.T, w int) (*Store, *ui.Tester, func()) {
	t.Helper()
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	fx := loadFixture(t)
	src := &accountSource{fx: fx}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.shell.chatTour = "done" // not this test's subject: its scrim would take the dock's presses
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	if raw, err := src.Workspace(ctx); err == nil {
		s.applyWorkspace(raw)
	}
	tt := ui.NewTester(s.View, w, 760)
	tt.SetPreferences(ui.Preferences{TextScale: 1})
	settle := func() {
		for i := 0; i < 20; i++ {
			for len(updates) > 0 {
				(<-updates)()
			}
			tt.Frame()
			time.Sleep(5 * time.Millisecond)
		}
		tt.Advance(time.Second)
	}
	settle()
	return s, tt, settle
}

func findPrefix(tt *ui.Tester, prefix string) bool {
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, prefix) {
			return true
		}
	}
	return false
}

// The owner's 12-15 dock: no back key, two icons that open their pending lists, the face
// that opens the box over the whole slot, and Esc back to the capsule.
func TestDockMergedOneSlot(t *testing.T) {
	for _, w := range []int{1180, 390} {
		t.Run(itoa(w), func(t *testing.T) {
			s, tt, settle := mergedDockWorld(t, w)
			if _, ok := tt.Find("Zoom out"); ok {
				t.Fatal("the merged dock still has its back key")
			}
			for _, p := range []string{"Artifacts, ", "Agents, "} {
				if !findPrefix(tt, p) {
					t.Fatalf("no %q icon on the capsule", p)
				}
			}
			faces := s.dockPending().faces
			if len(faces) == 0 {
				t.Fatal("the fixture should have agents that want the owner")
			}
			// The agents icon opens its list, one row per face; Esc closes it.
			if !s.clickPrefix(tt, "Agents, ") {
				t.Fatal("could not press the agents icon")
			}
			settle()
			if s.p6.pending != "agents" {
				t.Fatalf("pending = %q after the agents icon", s.p6.pending)
			}
			if _, ok := tt.Find("Agents waiting"); !ok {
				t.Fatal("the agents list did not open")
			}
			if _, ok := tt.Find("All agents"); !ok {
				t.Error("the list has no way to the agents stop")
			}
			tt.Key(0, ui.KeyEscape)
			settle()
			if s.p6.pending != "" {
				t.Fatal("Esc did not close the list")
			}
			// No face on the capsule (owner 12-15: 删掉 avatar&+号); ⏎ opens the box over the whole slot.
			if _, ok := tt.Find("New Claude Code agent"); ok {
				t.Fatal("the capsule still carries the new agent's face")
			}
			tt.Key(0, ui.KeyEnter)
			settle()
			if !s.promptShown() {
				t.Fatal("⏎ did not open the box")
			}
			// On the chat page the capsule and the box are one bar (owner 12-17: 把待办胶囊和输入框合并):
			// the icons stand at the box's head, and Esc leaves the bar where it is.
			if !findPrefix(tt, "Agents, ") || !findPrefix(tt, "Artifacts, ") {
				t.Error("the icons left the chat page's bar")
			}
			tt.Key(0, ui.KeyEscape)
			settle()
			if !s.promptShown() || !findPrefix(tt, "Agents, ") {
				t.Fatal("Esc took the chat page's bar apart")
			}
		})
	}
}

// A row of the agents list goes into that agent: its full view.
func TestDockMergedRowEntersAgent(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 1180)
	var local *p6Face
	for _, f := range s.dockPending().faces {
		if f.remote == nil && !f.isAway {
			f := f
			local = &f
			break
		}
	}
	if local == nil {
		t.Skip("no local face in the fixture")
	}
	s.p6.pending = "agents"
	settle()
	label := local.a.Name + ", " + map[bool]string{true: "needs you", false: "replied"}[local.a.Phase == "waiting"]
	if err := tt.Click(label); err != nil {
		t.Fatalf("press the row %q: %v", label, err)
	}
	settle()
	if s.full != local.a.ID {
		t.Fatalf("full = %q, want %q", s.full, local.a.ID)
	}
	if s.p6.pending != "" {
		t.Error("the list stayed open over the agent")
	}
}

// A pick enters that agent in full, and the dock's box comes speaking to it (owner 12-15:
// 输入框选中的agent和fullview切换联动, now that the chat page is the only Agents page).
func TestDockMergedPickEntersAgent(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 1180)
	rows := s.promptRows()
	if len(rows) == 0 {
		t.Skip("no crew")
	}
	s.pickAgent(rows[0].ID)
	settle()
	if s.full != rows[0].ID {
		t.Fatalf("a pick did not enter its agent: full %q", s.full)
	}
	if to, _ := s.promptTo(); !s.promptShown() || to != rows[0].ID {
		t.Fatalf("the box does not speak to the pick: shown %v, to %q", s.promptShown(), to)
	}
	// One bar (owner 12-17: 统一一下输入框): the capsule's icons head the box in full view too;
	// no capsule of its own beside the box, and no chip (L276: 桌面跟手机一样).
	box, _ := tt.Find("Reply to " + s.agentName(rows[0].ID, rows) + "…")
	send, _ := tt.Find("Send")
	iconName := ""
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, "Agents, ") {
			iconName = n.Name
		}
	}
	icon, _ := tt.Find(iconName)
	if iconName == "" || icon.Y < send.Y-20 || icon.Y > send.Y+send.H+20 || (box.W > 0 && icon.X > box.X) {
		t.Fatalf("the agents icon is not at the head of the box in full view: icon %+v send %+v", icon, send)
	}
	if _, ok := tt.Find(s.agentName(rows[0].ID, rows) + " · choose who the words go to"); ok {
		t.Error("the desk's full view still carries the agent's chip")
	}
	shelfShot(tt, "desk-full-one-bar.png")
}

func (s *Store) clickPrefix(tt *ui.Tester, prefix string) bool {
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, prefix) {
			return tt.Click(n.Name) == nil
		}
	}
	return false
}

// TestDockMergedFrames writes the merged dock's states for a person to look at:
// COOKREW_DOCK_FRAMES=<dir> go test ./app -run DockMergedFrames.
func TestDockMergedFrames(t *testing.T) {
	dir := os.Getenv("COOKREW_DOCK_FRAMES")
	if dir == "" {
		t.Skip("set COOKREW_DOCK_FRAMES to a folder to write the frames")
	}
	for _, w := range []int{1180, 390} {
		for _, skin := range []string{"ink", "glass", "chat"} {
			s, tt, settle := mergedDockWorld(t, w)
			s.Skin = skin
			if skin == "chat" {
				s.Skin = "ink"
			}
			settle()
			shot := func(name string) {
				writePNG(t, filepath.Join(dir, skin+"-"+itoa(w)+"-"+name+".png"), tt.Image())
			}
			shot("0-capsule")
			s.p6.pending = "agents"
			settle()
			shot("1-agents")
			s.p6.pending = "artifacts"
			settle()
			shot("2-artifacts")
			s.p6.pending = ""
			tt.Key(0, ui.KeyEnter)
			settle()
			shot("3-box")
		}
	}
}
