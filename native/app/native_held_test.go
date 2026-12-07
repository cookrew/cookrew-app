package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Owner 12-07: on the Agents stop the Launch settings sheet could not be
// scrolled; the TODO board's page behind it scrolled instead. A card's page is
// the system's web view, which takes the pointer wherever it is placed, so the
// stage under a sheet must not place one. The card is still drawn, never as
// the cast (「desktop始终使用webview渲染，不走回退」): the desktop shows a picture
// of its view instead (native_always.go · frozen).
func TestASheetOverTheStageHoldsItsWebViewsBack(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "https://docs.example/todo", native)
	// The card open in its full view on the stage, its tab's cast the store's.
	ws := s.openWorkspace()
	if ws == nil {
		t.Fatal("no open workspace")
	}
	ws.Loose = append(ws.Loose, FleetAttachment{ID: "c1", Kind: "browser", Title: "Docs"})
	card := s.itemCard("c1")
	if card == nil {
		t.Fatal("no card c1")
	}
	v.src, v.tab = s.src, activeBrowserTab(*card).ID
	s.cast = v
	s.item = "c1"
	shown := func() int {
		native.shown = nil
		ui.Render(s.View, 1180, 760, 1)
		n := 0
		for _, c := range native.shown {
			if c.ID == "c1" {
				n++
			}
		}
		return n
	}
	if shown() == 0 {
		t.Fatal("the card's page is not in the web view with nothing over the stage")
	}
	values := source.LaunchChoices{Registry: defaultRegistry, Multiplexer: "herdr"}
	s.launch = &launchSheet{details: map[string]bool{}, status: &source.LaunchStatus{Values: values, Running: values}, draft: values}
	if !s.sheetOverStage() {
		t.Fatal("Launch settings is not a sheet over the stage")
	}
	native.frozenAt = nil
	native.ready = true
	if shown() == 0 || len(native.frozenAt) == 0 {
		t.Fatal("under Launch settings the card is not drawn at all")
	}
	for _, f := range native.frozenAt {
		if !f {
			t.Fatalf("under Launch settings the card was drawn unfrozen: %v", native.frozenAt)
		}
	}
	native.frozenAt = nil
	if s.nativeHeld {
		t.Fatal("the hold outlived the stage: the sheets' own pages would be held too")
	}
	s.launch = nil
	if shown() == 0 {
		t.Fatal("the page did not come back to the web view once the sheet closed")
	}
	// The other sheets and menus over the stage hold it the same way.
	for name, open := range map[string]func(){
		"More menu":     func() { s.moreOpen = true },
		"Routing panel": func() { s.routing = &routing{open: true} },
		"Magpie sheet":  func() { s.modelGuide.sheetOpen = true },
	} {
		s.moreOpen, s.routing, s.modelGuide.sheetOpen = false, nil, false
		open()
		if !s.sheetOverStage() {
			t.Errorf("%s is not counted as over the stage", name)
		}
	}
}
