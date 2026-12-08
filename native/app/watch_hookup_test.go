package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// M13's entries in M16's shell: ⋯ → Apple Watch… (after Agent light), and the
// wall's SANDBOX….

func TestMoreOpensTheWatchSheet(t *testing.T) {
	f := &watchFake{account: "none", paired: true, pending: `[]`, waiting: `[]`}
	s, tt, settle, wait := runWatch(t, f)
	click(t, tt, settle, "More")
	wait("the watch rows", func() bool { return tt.HasText("APPLE WATCH…") && tt.HasText("FORGET THE WATCH") })
	texts := tt.Texts()
	at := func(s string) int {
		for i, t := range texts {
			if t == s {
				return i
			}
		}
		return -1
	}
	if light, watch := at("AGENT LIGHT: HOVER ONLY"), at("APPLE WATCH…"); light < 0 || watch != light+1 && watch < light {
		t.Fatalf("Apple Watch… is not after Agent light: %q", texts)
	}
	click(t, tt, settle, "Forget the watch")
	if !s.moreOpen || !tt.HasText("TAP AGAIN TO FORGET IT") {
		t.Fatalf("first tap: open=%v %q", s.moreOpen, tt.Texts())
	}
	click(t, tt, settle, "Apple Watch…")
	wait("the sheet", func() bool { return tt.HasText("Pair an Apple Watch") && tt.HasText("USE SIX DIGITS") })
	if s.moreOpen {
		t.Fatal("the menu stayed open under the sheet")
	}
}

func TestWallSandboxButton(t *testing.T) {
	f := &watchFake{pending: `[]`, waiting: `[]`}
	s, tt, settle, wait := runWatch(t, f)
	// The fixture's list is the workspace in front and one more (the wall needs a list).
	s.update(func() {
		s.List.Workspaces = []WorkspaceMeta{{ID: "ws1", Name: "中文 İ ws", Icon: "🗂"}, {ID: "ws2", Name: "Docs"}}
		s.List.ActiveID = "ws1"
	})
	settle()
	click(t, tt, settle, "More", "Workspaces…")
	wait("the strip", func() bool { return tt.HasText("SANDBOX…") && tt.HasText("HISTORY") })
	click(t, tt, settle, "Sandbox…")
	wait("the sheet", func() bool { return tt.HasText("Alpha İ") })
	if s.m13.share == nil || s.m13.share.workspaceID == "" || tt.HasText("SANDBOX…") {
		t.Fatalf("share %+v, strip still drawn: %q", s.m13.share, tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	settle()
	if s.m13.share != nil || s.wall == nil {
		t.Fatalf("Escape: share=%v wall=%v", s.m13.share != nil, s.wall != nil)
	}
}
