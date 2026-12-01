package app

import (
	"context"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A FINGER TAKES THE FACE IT IS ON. On a touch screen (MyGo's touch path:
// the iOS and Android hosts, the Tester's Finger*), a finger whose innermost
// element under it takes no press is taken for one on nothing and aimed at
// the nearest thing that does, up to 14 px off (touch.go · nearestPressable).
// It asks the innermost element alone, so a face's own picture under the
// finger sent the tap past the face: to the agents pill, or the next face.
// What a pressable draws inside it ignores the pointer (IgnoreInput), and the
// finger lands on what it is on.
func phoneCrew(t *testing.T, stop Stop) (*Store, *ui.Tester) {
	t.Helper()
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	s := &Store{stop: stop}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for !(s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.Activity) > 0) {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no crew")
		}
	}
	tt := ui.NewTester(s.View, 390, 844)
	tt.SetInsets(0, 0, 0, 0)
	tt.Frame()
	for deadline := time.Now().Add(5 * time.Second * testSlow); tt.FramePending(); tt.Frame() {
		if time.Now().After(deadline) {
			t.Fatal("the stage never rests")
		}
		time.Sleep(10 * time.Millisecond)
	}
	return s, tt
}

func tapAt(tt *ui.Tester, r ui.Rect) {
	x, y := r.X+r.W/2, r.Y+r.H/2
	tt.FingerDown(x, y)
	tt.FingerUp(x, y)
	tt.Frame()
}

// Each of the bar's faces, tapped on a phone, opens its own card where it stands.
func TestTouchBarFaceOpensItsCard(t *testing.T) {
	for _, stop := range []Stop{StopAgents, StopArtifacts, StopDevices} {
		s, tt := phoneCrew(t, stop)
		// The bar's own faces (the crew may have one of the same name).
		var faces []ui.AccessInfo
		for _, a := range tt.AccessAll() {
			if a.Role == ui.RoleGroup && a.Bounds.Y > 780 && a.Bounds.W == 24 {
				faces = append(faces, a)
			}
		}
		if len(faces) == 0 {
			t.Fatalf("stop %v: no faces in the bar: %q", stop, tt.Texts())
		}
		for _, f := range faces {
			s, tt = phoneCrew(t, stop)
			tapAt(tt, f.Bounds)
			if s.stop != stop || s.m17.bar == nil {
				t.Errorf("stop %v: a finger on %q went elsewhere: stop %v, card %v", stop, f.Name, s.stop, s.m17.bar != nil)
			}
		}
		_ = s
	}
}

// Between the faces is the agents pill: a finger there goes to the crew, as the mouse does.
func TestTouchBarBetweenFacesIsThePill(t *testing.T) {
	s, tt := phoneCrew(t, StopArtifacts)
	pill, ok := tt.AccessByRole(ui.RoleGroup, "agents")
	if !ok {
		t.Fatalf("no agents pill: %q", tt.Texts())
	}
	// The rightmost face's right edge, and 1 past it: on the pill, on no face.
	right := float32(0)
	for _, a := range tt.AccessAll() {
		if a.Role == ui.RoleGroup && a.Bounds.Y > 780 && a.Bounds.W == 24 && a.Bounds.X+24 > right {
			right = a.Bounds.X + 24
		}
	}
	if right == 0 || right+1 > pill.Bounds.X+pill.Bounds.W {
		t.Fatalf("no room past the faces: right %v pill %+v", right, pill.Bounds)
	}
	tapAt(tt, ui.Rect{X: right + 1, Y: pill.Bounds.Y + pill.Bounds.H/2, W: 0, H: 0})
	if s.stop != StopAgents {
		t.Fatalf("a finger past the faces did not reach the pill: stop %v, card %v", s.stop, s.m17.bar != nil)
	}
}

// The pill's sliver before its faces is its stop on a phone (p6GroupNarrow): a finger on it goes there.
func TestTouchBarSliverIsTheStop(t *testing.T) {
	s, tt := phoneCrew(t, StopArtifacts)
	pill, ok := tt.AccessByRole(ui.RoleGroup, "agents")
	if !ok {
		t.Fatalf("no agents pill: %q", tt.Texts())
	}
	tapAt(tt, ui.Rect{X: pill.Bounds.X + 3, Y: pill.Bounds.Y + pill.Bounds.H/2})
	if s.stop != StopAgents {
		t.Fatalf("a finger on the sliver did not reach the stop: stop %v, card %v", s.stop, s.m17.bar != nil)
	}
}
