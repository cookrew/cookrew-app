package app

import (
	"slices"

	"github.com/egoist/mygo/ui"
)

// THE ACTIVE FEED'S WATCH WORDS (owner 12-10: monitoring和shell做成和agent fullview视图中agent avatar
// 边上的monitoring状态一样可以点击). A message whose agent watches through a monitor or runs a shell in
// the background makes its state word and its "… monitoring" line buttons, as the full view's word is
// (stage_watch.go · stateWordSized): a press opens the same panel (watchPanelBody) under it, a
// second press, ×, Esc or a press outside it closes it.

// chatWatchToggle opens id's panel, or closes it when it is the open one.
func (s *Store) chatWatchToggle(id string) {
	s.chatLetFoot = true
	if s.chatWatchOpen == id {
		s.chatWatchOpen = ""
		return
	}
	s.chatWatchOpen = id
}

// chatWatchPanel makes a's watch words pressable (its state word, then its line) and, while open,
// draws its panel iw wide.
func (s *Store) chatWatchPanel(c *ui.Context, k Ink, a FleetAgent, iw float32, words ...ui.Element) {
	mons := s.monsOf(a.ID)
	if len(mons) == 0 || len(words) == 0 {
		if s.chatWatchOpen == a.ID && len(mons) == 0 {
			s.chatWatchOpen = "" // the watch ended: nothing left to show
		}
		return
	}
	label := "What is it watching?"
	if shellCount(mons) > 0 {
		label = watchLabel(mons)
	}
	toggle := func() { s.chatWatchToggle(a.ID) }
	for i, w := range words {
		if i == 0 {
			tapFeel(w.Key("chat-watch-word").Label(label).OnClick(toggle), k.Ink, k.R(4))
			continue
		}
		tapFeel(w.Key("chat-watch-line").Label(label+" (line)").OnClick(toggle), k.Ink, k.R(4))
	}
	if s.chatWatchOpen != a.ID {
		return
	}
	if c.Shortcut(0, ui.KeyEscape) {
		s.chatWatchOpen = ""
		return
	}
	pw := min(420, iw)
	panel := ui.Column(c).Width(pw).Padding(10, 12, 8, 12).Gap(8).Radius(k.R(12)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Key("chat-monitors").Label(watchLabel(mons)).OnClick(func() {}).Children(func() {
		s.watchPanelBody(c, k, a.ID, max(1, pw-24), func() { s.chatWatchOpen = "" })
	})
	// As the full view's: a press outside closes it, but not one on the words, which toggle it themselves.
	onWord := slices.ContainsFunc(words, func(w ui.Element) bool { return w.PressedInside() })
	if !onWord && panel.PressedOutside() {
		s.chatWatchOpen = ""
	}
}
