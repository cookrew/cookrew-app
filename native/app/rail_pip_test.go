package app

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner 12-09 (the design): the artifacts agents are operating rise in the pinned rail's bottom right,
// the newest in front, and leave for a wait or after quiet. No flicker: a picture lives at least its
// dwell, and a turn's phase never moves it.

func railPipStore(t *testing.T) *Store {
	t.Helper()
	s := p3Store(t, StopAgents)
	s.ctx = context.Background()
	cards := []Card{
		{ID: "b1", Kind: "note", Name: "Board", Content: "# Board\n- one", Pinned: true},
		{ID: "b2", Kind: "note", Name: "Swarm", Content: "# Swarm\n- two", Pinned: true},
		{ID: "b3", Kind: "note", Name: "Notes", Content: "# Notes\n- three", Pinned: true},
		{ID: "b4", Kind: "note", Name: "Console", Content: "# Console\n- four", Pinned: true},
	}
	s.Workspace.Nodes = append(s.Workspace.Nodes, cards...)
	s.Activity = map[string]Activity{"quinn": {Phase: "thinking"}, "pike": {Phase: "thinking"}}
	return s
}

func railPipAct(s *Store, agent, card string, at time.Time) {
	s.applyUseSignal([]byte(signalJSON(agent, "click", 300, 200, `,"card":"`+card+`"`)), at)
}

func TestAPictureRisesOnACommand(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now.Add(time.Second))
	if len(s.railPip.items) != 1 || s.railPip.items[0].card != "b1" || s.railPip.items[0].verb != "click" {
		t.Fatalf("pictures: %+v", s.railPip.items)
	}
	railPipAct(s, "pike", "b2", now.Add(2*time.Second))
	s.railPipUpdate(now.Add(3 * time.Second))
	if len(s.railPip.items) != 2 || s.railPip.items[1].card != "b2" {
		t.Fatalf("pictures: %+v", s.railPip.items)
	}
}

// The flicker the owner recorded: a phase blip (thinking → idle → thinking) sent the picture away.
func TestAPhaseBlipNeverMovesAPicture(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now.Add(time.Second))
	for _, ph := range []string{"idle", "thinking", "replied", "thinking"} {
		s.Activity["quinn"] = Activity{Phase: ph}
		s.railPipUpdate(now.Add(2 * time.Second))
		if s.railPip.items[0].phase == railPipLeaving {
			t.Fatalf("%s sent the picture away", ph)
		}
	}
}

func TestAPictureLeavesOnAWaitOrAfterQuiet(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now.Add(time.Second))
	// A wait: flagged once its dwell is done.
	s.Activity["quinn"] = Activity{Phase: "waiting"}
	s.railPipUpdate(now.Add(2 * time.Second))
	if s.railPip.items[0].phase != railPipRising && s.railPip.items[0].phase != railPipLive {
		t.Fatal("the picture left inside its dwell")
	}
	s.railPipUpdate(now.Add(railPipMinDwell + time.Second))
	if s.railPip.items[0].phase != railPipLeaving || !s.railPip.items[0].needs {
		t.Fatalf("a wait did not send it: %+v", s.railPip.items[0])
	}
	s.railPipUpdate(now.Add(railPipMinDwell + time.Second + railPipLeave + time.Millisecond))
	if len(s.railPip.items) != 0 {
		t.Fatalf("the flown picture stayed: %+v", s.railPip.items)
	}
	// Quiet, with the agent still thinking: it goes after the whole window.
	later := now.Add(railPipQuiet + 2*time.Second)
	railPipAct(s, "pike", "b2", later)
	s.railPipUpdate(later.Add(time.Second))
	s.railPipUpdate(later.Add(railPipQuiet + time.Millisecond))
	if len(s.railPip.items) != 1 || s.railPip.items[0].phase != railPipLeaving {
		t.Fatalf("quiet did not send it: %+v", s.railPip.items)
	}
}

func TestAtMostThreePicturesAndTheOldestLeaves(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	for i, card := range []string{"b1", "b2", "b3", "b4"} {
		railPipAct(s, "quinn", card, now.Add(time.Duration(i)*time.Second))
		s.railPipUpdate(now.Add(time.Duration(i)*time.Second + time.Millisecond))
	}
	// Past the newest's dwell: the oldest is the one that goes.
	s.railPipUpdate(now.Add(4*time.Second + railPipMinDwell))
	live := 0
	for _, it := range s.railPip.items {
		if it.phase != railPipLeaving {
			live++
		}
	}
	if live > railPipMax {
		t.Fatalf("live pictures: %d", live)
	}
}

func TestBrowserPreviewKeepsTheNewestStepsScreenshot(t *testing.T) {
	s := railPipStore(t)
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "web", Kind: "browser", Name: "Web"})
	var shot bytes.Buffer
	if err := jpeg.Encode(&shot, image.NewRGBA(image.Rect(0, 0, 12, 8)), nil); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	s.applyUseSignal(json.RawMessage(`{"agent":"quinn","card":"web","use":"browser","verb":"snapshot","at":42}`), now)
	it := s.railPip.find("web")
	if it == nil || it.pointed {
		t.Fatal("a read without a cursor should open a preview")
	}
	s.railPipStepFrame(browserStepFrameForTest(t, 42, shot.Bytes()))
	first := it.still
	if first == nil {
		t.Fatal("the preview did not receive the first frame")
	}
	s.applyUseSignal(json.RawMessage(`{"agent":"quinn","card":"web","use":"browser","verb":"scroll","at":43}`), now.Add(time.Millisecond))
	s.railPipStepFrame(browserStepFrameForTest(t, 42, shot.Bytes()))
	if it.still != first || it.verb != "scroll" || it.shotAt == it.stepAt {
		t.Fatal("a late screenshot replaced the preview, or the old one passed for the new step")
	}
	s.railPipStepFrame(browserStepFrameForTest(t, 43, shot.Bytes()))
	if it.still == nil || it.still == first || it.shotAt != 43 || s.railPip.find("web") != it {
		t.Fatal("the next screenshot did not refresh the same preview")
	}
}

// A command on a card whose picture is flying out calls it back, in front of the others.
func TestACalledBackPictureComesToTheFront(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	railPipAct(s, "pike", "b2", now.Add(time.Second))
	b1 := s.railPip.find("b1")
	b1.phase, b1.land = railPipLeaving, now.Add(2*time.Second)
	railPipAct(s, "quinn", "b1", now.Add(2*time.Second))
	if b1.phase == railPipLeaving || s.railPip.items[len(s.railPip.items)-1] != b1 {
		t.Fatalf("not called back to the front: %+v", s.railPip.items)
	}
}

func browserStepFrameForTest(t *testing.T, at int, jpeg []byte) json.RawMessage {
	t.Helper()
	frame, err := json.Marshal(map[string]any{"card": "web", "at": at, "jpeg": jpeg})
	if err != nil {
		t.Fatal(err)
	}
	return frame
}

func TestTheRailDrawsItsPictures(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now)
	k := InkOf(s.Skin, false)
	box := railBox{geo: deskRail, x: 880, y: 60, w: 300, h: 640}
	img := ui.Render(func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(k.Paper)
		s.railPipView(c, k, box, 300, 640)
	}, 1180, 760, 1)
	if img == nil || len(s.railPip.items) != 1 {
		t.Fatalf("rail pictures after a frame: %+v", s.railPip.items)
	}
}

// Owner 12-09: the design's top bar names the panel, and a tab's × (unpin) shows only while the
// pointer is on it. Owner 12-10 moved the panel to VS Code's editor groups: the grid's per-artifact
// cells (⤢ / pin / grip, and their Move grip) are gone — a group's shown tab always carries its ×,
// the others wait for the pointer. COOKREW_PINNED_FRAMES writes the frames (pinned_groups_view_test).
func TestThePanelsControlsShowOnHover(t *testing.T) {
	s, tt := pdUIStore(t)
	mx, my := pdMid(t, s, tt, 0)
	pdDrag(tt, pdTabRect(t, s, tt, "b2"), ui.Rect{}, mx, my) // Swarm joins Board's group, and is shown
	tt.Frame()
	if !tt.HasText("PINNED ARTIFACTS") {
		t.Fatalf("no top bar: %q", tt.Texts())
	}
	if _, ok := tt.Find("Unpin Swarm"); !ok {
		t.Fatalf("the shown tab has no ×: %q", tt.Texts())
	}
	if _, ok := tt.Find("Unpin Board"); ok {
		t.Fatal("a resting tab's unpin shows without the pointer on it")
	}
	r := pdTabRect(t, s, tt, "b1")
	tt.Move(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	tt.Frame()
	if _, ok := tt.Find("Unpin Board"); !ok {
		t.Fatal("hovering the tab did not show its unpin")
	}
}

// Owner 12-09: 「>>缩回去之后就没地方再打开PINNED Artifacts了」. Folding leaves a tab; the tab opens it again.
func TestAFoldedPanelLeavesATabThatOpensIt(t *testing.T) {
	s := railPipStore(t)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	if err := tt.Click("Fold the pinned rail"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if tt.HasText("PINNED ARTIFACTS") {
		t.Fatal("the panel stayed after folding")
	}
	if err := tt.Click("Open the pinned artifacts"); err != nil {
		t.Fatalf("no way back after folding: %v", err)
	}
	tt.Frame()
	if !tt.HasText("PINNED ARTIFACTS") {
		t.Fatal("the tab did not open the panel")
	}
}

// Owner 12-09: 「为何视图不是高保真」. A pinned browser in the panel is its own web view, square.
func TestAPinnedBrowserInThePanelIsItsWebView(t *testing.T) {
	native := &fakeNative{ready: true}
	s, _ := nativeStore(t, "https://docs.example/start", native)
	s.stop = StopAgents
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].Kind == "browser" {
			s.Workspace.Nodes[i].Pinned = true
		}
	}
	native.shown = nil
	ui.Render(s.View, 1180, 760, 1)
	if len(native.shown) == 0 {
		t.Fatal("the panel drew no pinned browser in its web view")
	}
}

// The phone recording, 12-09: a picture that left was raised again by the same command, every second.
func TestALeftPictureIsNotRaisedAgainByTheSameCommand(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now)
	s.railPipUpdate(now.Add(time.Second)) // live
	s.Activity["quinn"] = Activity{Phase: "waiting"}
	s.railPipUpdate(now.Add(railPipMinDwell + time.Second))
	gone := now.Add(railPipMinDwell + time.Second + railPipLeave + time.Millisecond)
	s.railPipUpdate(gone)
	if len(s.railPip.items) != 0 {
		t.Fatalf("it did not land: %+v", s.railPip.items)
	}
	s.railPipUpdate(gone.Add(time.Second))
	if len(s.railPip.items) != 0 {
		t.Fatal("the same command raised the picture again")
	}
	s.Activity["quinn"] = Activity{Phase: "thinking"}
	railPipAct(s, "quinn", "b1", gone.Add(2*time.Second))
	s.railPipUpdate(gone.Add(2 * time.Second))
	if len(s.railPip.items) != 1 {
		t.Fatal("a new command raised no picture")
	}
}

// Owner 12-09: the picture flies into the HITL box. Its card's face waits for it, then shows.
func TestTheFaceWaitsForItsPicture(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now)
	if !s.railPipHolds("b1") || s.railPipHolds("b2") {
		t.Fatal("holds the wrong faces")
	}
	s.railPipUpdate(now.Add(time.Second)) // live
	s.Activity["quinn"] = Activity{Phase: "waiting"}
	s.railPipUpdate(now.Add(railPipMinDwell + time.Second))
	if !s.railPipHolds("b1") {
		t.Fatal("the face showed before the picture landed")
	}
	s.railPipUpdate(now.Add(railPipMinDwell + time.Second + railPipLeave + time.Millisecond))
	if s.railPipHolds("b1") {
		t.Fatal("the face stayed hidden after the landing")
	}
}

// A flight is drawn over the stage, outside the panel: it renders, and only while leaving.
func TestAFlightIsDrawnOverTheStage(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now)
	it := s.railPip.items[0]
	it.sx, it.sy, it.sw, it.sh, it.seen = 860, 500, 240, 176, true
	it.phase, it.land = railPipLeaving, time.Now()
	k := InkOf(s.Skin, false)
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(k.Paper)
		s.railPipFlights(c, k)
	}, 1180, 760)
	tt.Frame()
	if !tt.HasText("CLICK") {
		t.Fatalf("no flight drawn: %q", tt.Texts())
	}
}
