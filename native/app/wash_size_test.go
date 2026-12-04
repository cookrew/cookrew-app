package app

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The artifacts stop of a workspace with hundreds of browsers and notes, in a
// big window: its ground is one wash as tall as the whole grid. Made at the
// grid's own device pixels, it was a texture past Metal's 16384, and Metal
// aborted the app the moment the ARTIFACTS pill was pressed (0.7.5, owner's
// Cookrew Dev: 331 browsers, 106 notes, a maximized window).
func TestArtifactsGroundStaysUnderTheGPULimit(t *testing.T) {
	fx := loadFixture(t)
	ws := &fx.Machines[0].Snapshot.Workspaces[0]
	for i := range 450 {
		kind := "browser"
		if i%4 == 0 {
			kind = "note"
		}
		ws.Loose = append(ws.Loose, FleetAttachment{ID: fmt.Sprintf("item-%03d", i), Kind: kind, Title: fmt.Sprintf("item %d", i)})
	}
	src := &accountSource{fx: fx}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopArtifacts}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 2560, 1440)
	for !tt.HasText("item 449") || s.Workspace == nil {
		tt.Frame()
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		case <-ctx.Done():
			t.Fatalf("no artifacts: %q", tt.Texts())
		}
	}
	tt.Frame()
	grainMu.Lock()
	defer grainMu.Unlock()
	if len(washCache) == 0 {
		t.Fatal("no wash was drawn: the test no longer reaches the ground")
	}
	for k := range washCache {
		if k.w > washMax || k.h > washMax {
			t.Errorf("a wash of %d × %d px: over %d, past what a GPU takes", k.w, k.h, washMax)
		}
	}
}

// A capped wash keeps its proportions and its fades' share of each side, so
// stretched back over the box it draws the same soft edge.
func TestWashPixelsKeepTheFade(t *testing.T) {
	w, h, fx, fy := washPixels(3000, 40000, 213, 5549)
	if w > washMax || h > washMax || w < 1 || h < 1 {
		t.Fatalf("%d × %d", w, h)
	}
	if got, want := fy/float32(h), float32(5549)/40000; got < want*0.98 || got > want*1.02 {
		t.Fatalf("fy share %v, want %v", got, want)
	}
	if got, want := fx/float32(w), float32(213)/3000; got < want*0.95 || got > want*1.05 {
		t.Fatalf("fx share %v, want %v", got, want)
	}
	if w, h, fx, fy := washPixels(1200, 800, 85, 111); w != 1200 || h != 800 || fx != 85 || fy != 111 {
		t.Fatalf("a small wash changed: %d × %d, %v %v", w, h, fx, fy)
	}
}
