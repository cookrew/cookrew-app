package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Owner 12-07: on the Agents stop the Launch settings sheet could not be
// scrolled; the TODO board's page behind it scrolled instead. A card's page is
// the system's web view, which takes the pointer wherever it is placed, so the
// stage under a sheet must not place one: the card shows its cast until the
// sheet closes.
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
	if n := shown(); n != 0 {
		t.Fatalf("under Launch settings the stage still placed the card's web view %d times", n)
	}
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
