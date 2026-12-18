package app

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// chatFullWorld is the fixture's Agents chat page with the merged dock on.
func chatFullWorld(t *testing.T, w int) (*Store, *ui.Tester, func()) {
	t.Helper()
	s, tt, settle := mergedDockWorld(t, w)
	s.shell.chatTour = "done" // its first-run tour takes Esc
	settle()
	if !s.agentsChatOn() {
		t.Fatal("the chat page is not on")
	}
	return s, tt, settle
}

func chatTwoAgents(t *testing.T, s *Store) (FleetAgent, FleetAgent) {
	t.Helper()
	ws := s.openWorkspace()
	if ws == nil || len(ws.Agents) < 2 {
		t.Skip("the fixture needs two agents")
	}
	return ws.Agents[0], ws.Agents[1]
}

// Owner 12-15 (L194): Reply goes into the agent's full view, which stands in the Active column
// on a desk, with back, full screen and close side by side; the home page's box makes new agents only.
func TestFullInActiveColumn(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	a, b := chatTwoAgents(t, s)
	if a.Phase == "waiting" {
		a = b // Esc would answer its menu
	}
	if a.Phase == "waiting" {
		t.Skip("the fixture's first two agents both wait")
	}
	if to, _ := s.promptTo(); to != "" {
		t.Fatalf("the home page's box speaks to %q, want a new agent", to)
	}
	s.chatPick(a, true) // Reply
	settle()
	if s.full != a.ID || !s.fullInActive() {
		t.Fatalf("full = %q inActive = %v after Reply on %s", s.full, s.fullInActive(), a.Name)
	}
	if _, ok := tt.Find(a.Name + "'s terminal"); !ok && s.lookOf(&a) == LookLive {
		t.Error("the full view's terminal is not drawn")
	}
	for _, label := range []string{"Back to agents", "Full screen", "Close " + a.Name} {
		if _, ok := tt.Find(label); !ok {
			t.Errorf("the head has no %q key", label)
		}
	}
	if _, ok := tt.Find("Remove " + a.Name); ok {
		t.Error("the head still carries the retire ×")
	}
	if to, _ := s.promptTo(); to != a.ID {
		t.Errorf("the box speaks to %q in %s's full view", to, a.Name)
	}
	// The box is the dock's, at the stage's foot, under the column (not inside it).
	if !s.promptShown() {
		t.Fatal("the dock's box did not open for the agent in full")
	}
	if b, ok := tt.Find("Send"); !ok {
		t.Error("no box in the dock")
	} else if b.Y+b.H < 760-dockH-dockBottom {
		t.Errorf("the box stands at y %v, not in the dock's slot", b.Y)
	}
	tt.Key(0, ui.KeyEscape)
	settle()
	// One bar (owner 12-17: 统一一下输入框): the box stays, as on the chat page.
	if !s.promptShown() || s.full != a.ID {
		t.Errorf("Esc: box shown = %v, full = %q (want the one bar, still in full)", s.promptShown(), s.full)
	}
	// ⏎ opens it again, still speaking to the agent in full.
	tt.Key(0, ui.KeyEnter)
	settle()
	if to, _ := s.promptTo(); !s.promptShown() || to != a.ID {
		t.Errorf("⏎ in full: box shown = %v, speaking to %q", s.promptShown(), to)
	}
	// The bench stays beside it: the page is still the chat page.
	if !s.chatPageOn() {
		t.Error("the chat page went away under the full view")
	}

	if err := tt.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	settle()
	if !s.fullMax || s.fullInActive() {
		t.Fatal("full screen did not take the whole stage")
	}
	if err := tt.Click("Back into the Active column"); err != nil {
		t.Fatal(err)
	}
	settle()
	if !s.fullInActive() {
		t.Fatal("the view did not come back into the Active column")
	}
	if err := tt.Click("Close " + a.Name); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.full != "" || !s.agentsChatOn() {
		t.Fatalf("close left full = %q", s.full)
	}
}

// 「输入框选中的 agent 和 agent fullview 视图的切换是联动的」: a pick in the box turns the full view,
// and letting go of the agent closes it for a new agent's box on the home page.
func TestFullFollowsTheBox(t *testing.T) {
	s, _, settle := chatFullWorld(t, 1280)
	a, b := chatTwoAgents(t, s)
	s.openFull(a.ID)
	settle()
	s.pickAgent(b.ID)
	settle()
	if s.full != b.ID {
		t.Fatalf("a pick of %s left the full view on %q", b.Name, s.full)
	}
	if to, _ := s.promptTo(); to != b.ID {
		t.Fatalf("the box speaks to %q after the pick", to)
	}
	s.openFull("") // back: a turn between agents is a page of the deck, so back is the Agents page
	settle()
	if s.full != "" {
		t.Fatalf("back went to %q, want the Agents page", s.full)
	}
	s.openFull(a.ID)
	settle()
	s.letGo(a.ID)
	settle()
	if s.full != "" || !s.promptShown() {
		t.Fatalf("letting go: full = %q, box shown = %v", s.full, s.promptShown())
	}
	if to, _ := s.promptTo(); to != "" {
		t.Errorf("the home page's box speaks to %q", to)
	}
}

// A phone keeps its whole-screen full view; Reply still goes there.
func TestFullOnAPhoneTakesTheScreen(t *testing.T) {
	s, _, settle := chatFullWorld(t, 390)
	a, _ := chatTwoAgents(t, s)
	s.chatPick(a, true)
	settle()
	if s.full != a.ID || s.fullInActive() {
		t.Fatalf("phone: full = %q inActive = %v", s.full, s.fullInActive())
	}
}

// TestFullInActiveFrames writes the Active column's full view for a person to look at:
// COOKREW_DOCK_FRAMES=<dir> go test ./app -run FullInActiveFrames.
func TestFullInActiveFrames(t *testing.T) {
	dir := os.Getenv("COOKREW_DOCK_FRAMES")
	if dir == "" {
		t.Skip("set COOKREW_DOCK_FRAMES to a folder to write the frames")
	}
	for _, skin := range []string{"ink", "glass"} {
		s, tt, settle := chatFullWorld(t, 1280)
		s.Skin = skin
		a, _ := chatTwoAgents(t, s)
		s.chatPick(a, true)
		settle()
		writePNG(t, filepath.Join(dir, "full-"+skin+"-0-active.png"), tt.Image())
		s.fullMax = true
		settle()
		writePNG(t, filepath.Join(dir, "full-"+skin+"-1-max.png"), tt.Image())
	}
}

// Owner 12-16 (「把cookrew artifacts做成统一的活动视图」): an artifact in full stands in the Active
// column as an agent does — the bench and the Shelf beside it, back, full screen and close in
// its head, its ⤢ for the whole stage — and its Shelf row says it is the one open.
func TestItemInActiveColumn(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	ids, things, _ := s.itemDeck()
	if len(ids) == 0 {
		t.Skip("the fixture has no artifacts")
	}
	it := things[ids[0]]
	if err := tt.Click("Open artifact: " + it.Title); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.item != it.ID || !s.itemInActive() || !s.chatPageOn() {
		t.Fatalf("item = %q inActive = %v chat page = %v after the Shelf press", s.item, s.itemInActive(), s.chatPageOn())
	}
	if _, ok := tt.Find("Open artifact: " + it.Title); !ok {
		t.Error("the Shelf went away beside the artifact")
	}
	if !s.shelfShown(chatShelfItem{t: it.FleetAttachment}) {
		t.Error("the open artifact's Shelf row is not marked")
	}
	for _, label := range []string{"Back to agents", "Whole stage", "Close " + it.Title} {
		if _, ok := tt.Find(label); !ok {
			t.Errorf("the head has no %q key", label)
		}
	}
	col, ok := tt.Find("Close " + it.Title)
	if side, sok := tt.Find("Open artifact: " + it.Title); ok && sok && col.X <= side.X+side.W {
		t.Errorf("the head's × at x %v stands over the Shelf (its right %v)", col.X, side.X+side.W)
	}

	if err := tt.Click("Whole stage"); err != nil {
		t.Fatal(err)
	}
	settle()
	if !s.fullMax || s.itemInActive() || s.item != it.ID {
		t.Fatalf("full screen: max = %v inActive = %v item = %q", s.fullMax, s.itemInActive(), s.item)
	}
	if err := tt.Click("Back into the Active column"); err != nil {
		t.Fatal(err)
	}
	settle()
	if !s.itemInActive() {
		t.Fatal("the artifact did not come back into the Active column")
	}
	if err := tt.Click("Close " + it.Title); err != nil {
		t.Fatal(err)
	}
	settle()
	if s.item != "" || !s.agentsChatOn() {
		t.Fatalf("close left item = %q", s.item)
	}
}

// A phone's narrow stage keeps the artifact over the whole stage: the column is a desk's.
func TestItemInActiveNotOnPhone(t *testing.T) {
	s, _, settle := chatFullWorld(t, 600)
	ids, _, _ := s.itemDeck()
	if len(ids) == 0 {
		t.Skip("the fixture has no artifacts")
	}
	s.openItem(ids[0])
	settle()
	if s.itemInActive() {
		t.Error("the artifact stands in the Active column on a phone")
	}
}

// One bar (owner 12-17: 统一一下输入框，active和fullview的表现不一致): a phone's full view carries the
// chat page's box, the capsule's icons at its head, the agent's face after them, room for the words.
func TestOneBarInPhoneFullView(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 390)
	a, b := chatTwoAgents(t, s)
	if a.Phase == "waiting" {
		a = b
	}
	icon := func() (string, bool) {
		for _, n := range tt.AccessAll() {
			if strings.HasPrefix(n.Name, "Agents, ") {
				return n.Name, true
			}
		}
		return "", false
	}
	onChat, ok := icon()
	if !ok {
		t.Fatalf("no agents icon in the chat page's box: %q", tt.Texts())
	}
	chatIcon, _ := tt.Find(onChat)
	s.openFull(a.ID)
	settle()
	inFull, ok := icon()
	if !ok || !s.promptShown() {
		t.Fatalf("the full view's box lost the capsule's icons (shown %v)", s.promptShown())
	}
	// The chat page carries the Artifacts | Agents tab bar over the box; the full view folds it
	// back into the box's head (the agent's own face), so the icon is in the box, not in one place.
	if fullIcon, _ := tt.Find(inFull); fullIcon.W <= 0 || chatIcon.W <= 0 {
		t.Errorf("the agents icon is not drawn: chat %+v, full %+v", chatIcon, fullIcon)
	}
	// Lighter (owner 12-17, L268): no chip and no × after the icons; the head and the words name the agent.
	if _, ok := tt.Find(a.Name + " · choose who the words go to"); ok {
		t.Error("the phone's full view still carries the agent's chip")
	}
	if _, ok := tt.Find("Stop prompting " + a.Name); ok {
		t.Error("the phone's full view still carries the chip's ×")
	}
	// The capsule's icons open their lists here too (L268: 点击胶囊的两个按钮是不显示任何东西的).
	for _, which := range []struct{ prefix, list string }{{"Agents, ", "Agents waiting"}, {"Artifacts, ", "Artifacts waiting"}} {
		var name string
		for _, n := range tt.AccessAll() {
			if strings.HasPrefix(n.Name, which.prefix) {
				name = n.Name
			}
		}
		if err := tt.Click(name); err != nil {
			t.Fatalf("%s: %v", which.prefix, err)
		}
		settle()
		if _, ok := tt.Find(which.list); !ok {
			t.Errorf("a press on %q in the full view showed no list", name)
		}
		shelfShot(tt, "full-view-"+strings.ToLower(strings.TrimSuffix(which.prefix, ", "))+"-list.png")
		s.p6.pending = ""
		settle()
	}
	if s.full != a.ID {
		t.Errorf("the lists took the full view away (full = %q)", s.full)
	}
}

// No box under an artifact in full (owner 12-17, L267: 输入框在artifact视图下还存在，该退役): the chat
// page's box, always open there, does not follow an artifact in, on a phone's pushed page, in a
// desk's Active column or over the whole stage; back on the chat page it is there again.
func TestNoBoxUnderAnArtifact(t *testing.T) {
	for _, w := range []int{390, 1280} {
		s, tt, settle := chatFullWorld(t, w)
		ids, _, _ := s.itemDeck()
		if len(ids) == 0 {
			t.Skip("the fixture has no artifacts")
		}
		if _, ok := tt.Find("Send"); !ok {
			t.Fatalf("w %d: the chat page has no box", w)
		}
		s.openItem(ids[0])
		settle()
		shelfShot(tt, fmt.Sprintf("no-box-artifact-%d.png", w))
		if _, ok := tt.Find("Send"); ok {
			t.Errorf("w %d: the box stands under the artifact", w)
		}
		if w > p6NarrowW {
			s.fullMax = true
			settle()
			if _, ok := tt.Find("Send"); ok {
				t.Errorf("w %d: the box stands under the artifact over the whole stage", w)
			}
			s.fullMax = false
		}
		s.openItem("")
		settle()
		if _, ok := tt.Find("Send"); !ok {
			t.Errorf("w %d: the chat page lost its box after the artifact", w)
		}
	}
}

// Plan B (owner 12-18, L279): in an agent's full view the capsule's agents icon wears that agent's
// face, and its list opens with that agent first, marked; on the chat page it is the agents icon again.
func TestCapsuleWearsTheAgentInFull(t *testing.T) {
	for _, w := range []int{390, 1280} {
		s, tt, settle := chatFullWorld(t, w)
		a, _ := chatTwoAgents(t, s)
		icon := func() (ui.AccessInfo, bool) {
			for _, n := range tt.AccessAll() {
				if strings.HasPrefix(n.Name, "Agents, ") {
					return n, true
				}
			}
			return ui.AccessInfo{}, false
		}
		if n, ok := icon(); !ok || strings.Contains(n.Name, "in view") {
			t.Fatalf("w %d: the chat page's agents icon %q", w, n.Name)
		}
		s.openFull(a.ID)
		settle()
		n, ok := icon()
		if !ok || !strings.HasSuffix(n.Name, a.Name+" in view") {
			t.Fatalf("w %d: the icon does not wear %s: %q", w, a.Name, n.Name)
		}
		if err := tt.Click(n.Name); err != nil {
			t.Fatal(err)
		}
		settle()
		cur, ok := tt.Find(a.Name + ", in view")
		if !ok {
			t.Fatalf("w %d: the list has no row for the agent in view: %q", w, tt.Texts())
		}
		for _, r := range tt.AccessAll() {
			if strings.HasPrefix(r.Name, a.Name+", ") && r.Name != a.Name+", in view" {
				t.Errorf("w %d: %s is in the list twice (%q)", w, a.Name, r.Name)
			}
		}
		head, _ := tt.Find("Agents waiting")
		for _, r := range tt.AccessAll() {
			if b := r.Bounds; b.Y > head.Y && b.Y < cur.Y && strings.Contains(r.Name, ", ") && b.H > 30 {
				t.Errorf("w %d: %q stands above the agent in view", w, r.Name)
			}
		}
		shelfShot(tt, fmt.Sprintf("capsule-wears-agent-%d.png", w))
		s.p6.pending = ""
		settle()
		s.closeFull()
		settle()
		if n, ok := icon(); !ok || strings.Contains(n.Name, "in view") {
			t.Errorf("w %d: back on the chat page the icon still wears an agent: %q", w, n.Name)
		}
	}
}
