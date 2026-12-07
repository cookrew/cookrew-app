package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// The open agent's own block of ⋯ (TerminalOverlay.tsx · the zoomSlots.menu
// portal; header.css · .cr-more-zoom): the agent's name as a group head, then
// Rename, Role, fork, lane…, Translate, the transcript's title mode, Back (Esc)
// and Close card & kill session (⌘W), in the ⋯ menu's own rows, a rule under
// them.

// p2TitleMode is checkpoint-sync.ts · useTitleMode: "conclusion" (the default) or "precise".
func (s *Store) p2TitleMode() string {
	if s.shell.titleMode == "precise" {
		return "precise"
	}
	return "conclusion"
}

func (s *Store) p2ToggleTitleMode() {
	if s.p2TitleMode() == "conclusion" {
		s.shell.titleMode = "precise"
	} else {
		s.shell.titleMode = "conclusion"
	}
	s.saveShellPrefs()
}

func (s *Store) fullMoreRows(c *ui.Context, k Ink, w float32) {
	a, _ := s.fullAgent()
	if a == nil {
		return
	}
	id, name := a.ID, a.Name
	ui.Column(c).FillWidth().Children(func() {
		// .cr-more-group as the block's first child: no rule above, 8 8 3 in, 8px mono capitals at .1em.
		ui.Text(c, strings.ToUpper(name)).Font(Mono).FontSize(8).LineHeight(1.25).LetterSpacing(0.8).TextColor(k.Muted).
			Padding(8, 8, 3, 8).SingleLine().FillWidth()
		kbdRow := func(icon, label, kbd string, press func()) {
			ui.Row(c).FillWidth().MinHeight(32).Padding(6, 8).Gap(9).AlignItems(ui.Center).Label(label).Key("more-" + label).
				OnClick(press).Children(func() {
				k.CrGlyph(c, icon, k.Ink, 13)
				s.moreLabel(c, k, label)
				if kbd != "" {
					// .cr-more-item kbd: 10px mono in the muted ink, as the row's capitals. The menu is as
					// wide as its widest row (fit-content): this one's words and its key, 9 apart.
					up, key := strings.ToUpper(label), strings.ToUpper(kbd)
					lw, _ := c.MeasureText(0, ui.Span{Text: up, Font: Mono, Size: 9.5})
					kw, _ := c.MeasureText(0, ui.Span{Text: key, Font: Mono, Size: 10})
					sh := &s.shell
					sh.moreWidest = max(sh.moreWidest, lw+0.76*float32(len([]rune(up)))+9+kw+0.8*float32(len([]rune(key))))
					ui.Text(c, key).Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(k.Muted).NoWrap()
				}
			})
		}
		kbdRow("note", "Rename", "", func() {
			s.moreOpen = false
			s.startRename(id, nameAtFull, name)
		})
		kbdRow("fork", "Role, fork, lane…", "", func() {
			s.moreOpen = false
			s.openCardMenu(id, w-16-250, 44)
		})
		s.fullTranslateRows(c, k)
		titles, icon := "Titles: conclusions", "summary"
		if s.p2TitleMode() == "precise" {
			titles, icon = "Titles: precise prompts", "terminal"
		}
		kbdRow(icon, titles, "", func() {
			s.p2ToggleTitleMode()
			s.moreOpen = false
		})
		kbdRow("collapse", "Back", "Esc", func() {
			s.moreOpen = false
			s.openFull("")
		})
		// The renderer's requestClose: the confirm first (confirm.go), then the card and its session go.
		kbdRow("close", "Close card & kill session", ShortcutCloseTopmost.Label(keysGOOS), func() {
			s.moreOpen = false
			s.closing, s.closeErr = id, ""
		})
	})
	// .cr-more-zoom's border-bottom: 1.5px of the rule, drawn on the pixel as Chrome does at ×1.
	ui.Box(c).FillWidth().Height(1).Background(k.Rule).Margin(0, 0, 4, 0)
}
