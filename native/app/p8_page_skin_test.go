package app

import (
	"context"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// main.tsx · applyTheme(storedTheme()) with skin-sync.ts: a browser page wears the skin it kept
// until its machine says its own, then wears that and keeps it.
func TestPageWearsItsKeptSkinUntilTheMachineSays(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	var kept []string
	s := &Store{stop: StopWorkspaces, PhonePage: true, KeptSkin: "obsidian", KeepSkin: func(id string) { kept = append(kept, id) }}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for s.localMachine() == nil || s.localMachine().Snapshot == nil {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no fleet")
		}
	}
	s.Skin = "" // the machine has not said yet
	tt := ui.NewTester(s.View, 1180, 760)
	paper := func() ui.Color {
		tt.Frame()
		r, g, b, _ := tt.Image().At(6, 400).RGBA()
		return ui.RGB(uint8(r>>8), uint8(g>>8), uint8(b>>8))
	}
	near := func(a, b ui.Color) bool {
		return abs(int(a.R)-int(b.R)) < 24 && abs(int(a.G)-int(b.G)) < 24 && abs(int(a.B)-int(b.B)) < 24
	}
	if got := paper(); !near(got, InkOf("obsidian", true).Paper) || len(kept) != 0 {
		t.Fatalf("before the machine says: %v (obsidian's %v), kept %q", got, InkOf("obsidian", true).Paper, kept)
	}
	s.Skin = "sakura" // SkinChanged
	if got := paper(); !near(got, InkOf("sakura", false).Paper) || len(kept) != 1 || kept[0] != "sakura" {
		t.Fatalf("after: %v (sakura's %v), kept %q", got, InkOf("sakura", false).Paper, kept)
	}
	paper()
	if len(kept) != 1 {
		t.Fatalf("kept again: %q", kept)
	}
}
