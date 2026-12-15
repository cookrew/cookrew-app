package app

import (
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE PHONE'S NEW-AGENT MODEL MENU (owner 2026-12-15: 模型 effort 不支持滚动和搜索): a long
// catalog folds to its newest rows, the box searches every row, ⏎ takes the first, and the
// panel never runs past the stage's head — the rows scroll under it.

// tuneMenuPhone is the phone's prompt with a gateway listing a long catalog, its tune menu open.
func tuneMenuPhone(t *testing.T) (*Store, *ui.Tester) {
	t.Helper()
	s, _ := p2Store(t)
	models := []RouteModel{{ID: "group/default", DisplayName: "default", OwnedBy: "magpie", Group: true, Levels: []string{"low", "medium", "high"}}}
	for _, id := range []string{
		"workbuddy-ai/hy4std", "workbuddy-ai/hy4flash", "workbuddy-ai/hy4flash-free", "workbuddy-ai/minimax-m4",
		"workbuddy-ai/deepseek-v4.1-flash-sg", "workbuddy-ai/deepseek-v4.1-flash", "workbuddy-ai/gpt-6.2-astra",
		"workbuddy-ai/gpt-6-astra", "workbuddy-ai/gpt-6.2-sol", "workbuddy-ai/gpt-6.1-terra",
		"workbuddy-ai/grok-4.7", "workbuddy-ai/glm-5.3",
	} {
		models = append(models, RouteModel{ID: id, DisplayName: id, OwnedBy: "magpie", Levels: []string{"low", "medium", "high"}})
	}
	def := "group/default"
	s.routing = &routing{state: &RouteState{Status: "online", DefaultModel: &def, Models: models}, read: true, available: true}
	s.openPrompt()
	tt := ui.NewTester(s.View, 390, 844)
	tt.Frame()
	tt.Frame()
	s.pr.tuneOpen = true
	tt.Frame()
	return s, tt
}

func TestP2TuneMenuFoldsAndStaysOnTheStage(t *testing.T) {
	_, tt := tuneMenuPhone(t)
	writePNG(t, filepath.Join("..", "parity", "out", "p2-tune-menu-folded.png"), tt.Image())
	if !tt.HasText("more models…") {
		t.Fatalf("no fold: %q", tt.Texts())
	}
	if tt.HasText("workbuddy-ai/hy4flash-free") {
		t.Fatalf("a folded row shows")
	}
	r, ok := tt.Find("The new agent's model and effort")
	if !ok {
		t.Fatal("no menu")
	}
	if r.Y < 0 || r.Y+r.H > 844 {
		t.Fatalf("the menu runs off the stage: %+v", r)
	}
}

func TestP2TuneMenuUnfoldsAndScrolls(t *testing.T) {
	_, tt := tuneMenuPhone(t)
	if err := tt.Click("11 more models…"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	writePNG(t, filepath.Join("..", "parity", "out", "p2-tune-menu-unfolded.png"), tt.Image())
	if !tt.HasText("workbuddy-ai/glm-5.3") {
		t.Fatalf("unfolded, the last row does not show: %q", tt.Texts())
	}
	r, ok := tt.Find("The new agent's model and effort")
	if !ok {
		t.Fatal("no menu")
	}
	if r.Y < 0 || r.Y+r.H > 844 {
		t.Fatalf("the unfolded menu runs off the stage: %+v", r)
	}
	before, ok := tt.Find("MODEL")
	if !ok {
		t.Fatal("no MODEL heading")
	}
	tt.Scroll(r.X+r.W/2, r.Y+r.H/2, 0, 160)
	tt.Frame()
	after, ok := tt.Find("MODEL")
	if !ok {
		t.Fatal("the MODEL heading left the list")
	}
	if after.Y >= before.Y {
		t.Fatalf("the list did not scroll under the box: %v → %v", before, after)
	}
}

func TestP2TuneMenuSearchesEveryRow(t *testing.T) {
	s, tt := tuneMenuPhone(t)
	if err := tt.Click("Search models"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	tt.Type("hy4flash-free")
	tt.Frame()
	if !tt.HasText("workbuddy-ai/hy4flash-free") {
		t.Fatalf("the search found no folded row: %q", tt.Texts())
	}
	if tt.HasText("workbuddy-ai/hy4std") {
		t.Fatalf("a row the query does not match shows: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if got := s.pr.tunes["Claude Code"].Model; got != "workbuddy-ai/hy4flash-free" {
		t.Fatalf("⏎ picked %q", got)
	}
	if s.pr.tuneOpen || tt.HasText("search models") {
		t.Fatal("a model pick left the menu open")
	}
	if !tt.HasText("hy4flash-free ▾") {
		t.Fatalf("the chip does not show the new model: %q", tt.Texts())
	}
}

// A MODEL PICK CLOSES THE MENU AND THE CHIP TAKES THE NEW MODEL (owner 2026-12-15: 点击模型选中后,
// popout 的选项卡应该退出, trip 切到新模型).
func TestP2TuneMenuAModelPickClosesIt(t *testing.T) {
	s, tt := tuneMenuPhone(t)
	if err := tt.Click("direct · opus"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if s.pr.tuneOpen {
		t.Fatal("the menu stayed open after the pick")
	}
	if !tt.HasText("direct · opus ▾") {
		t.Fatalf("the chip does not show the pick: %q", tt.Texts())
	}
}
