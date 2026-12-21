package app

import (
	"os"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestGuestMainDisplayAndPinnedBrowserBothPaint(t *testing.T) {
	withDock(t)
	dockMergedOn = true // the shipped layout: the artifact stands beside the pinned panel
	t.Cleanup(func() { dockMergedOn = false })
	s, settle := p6Store(t, StopAgents)
	s.p6.guestIn = true // remote workspace, so neither view has a local webview
	const screen, browser = "rr-screen", "rr-browser"
	s.itemCard(browser).Pinned = true
	s.openItem(screen)
	view := ui.NewTester(s.View, 1480, 870)
	t.Cleanup(func() { s.closeCast(); s.closeCastUnlessPinned() })
	deadline := time.Now().Add(2 * testSlow * time.Second)
	for {
		view.Frame()
		settle()
		if s.cast != nil && s.cast.id == screen && s.cast.frame != nil && s.railCast != nil && s.railCast.id == browser && s.railCast.frame != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("not both painted: main=%v rail=%v rail-shown=%v", s.cast != nil && s.cast.frame != nil, s.railCast != nil && s.railCast.frame != nil, view.HasText("PINNED ARTIFACTS"))
		}
		time.Sleep(10 * time.Millisecond)
	}

	if file := os.Getenv("COOKREW_CAST_QA_SHOT"); file != "" {
		writePNG(t, file, view.Image())
	}
	main, pin := s.cast, s.railCast
	for range 4 {
		view.Frame()
		settle()
	}
	if s.cast != main || s.railCast != pin {
		t.Fatal("redrawing replaced an open cast")
	}
	s.openItem("")
	if s.cast != nil || s.railCast != pin {
		t.Fatal("closing the main display disturbed the pinned browser")
	}
	s.itemCard(browser).Pinned = false
	s.closeCastUnlessPinned()
	if s.railCast != nil {
		t.Fatal("the unpinned browser still holds its stream")
	}
}
