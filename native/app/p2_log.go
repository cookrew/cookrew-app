package app

import "github.com/egoist/mygo/ui"

// p2LogTurn draws the flat record defined by full-views.css's look-log rules.
func (s *Store) p2LogTurn(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, b TraceBlock, w float32, last bool, room p7RowRoom) {
	w = min(w-28, 820)
	ui.Column(c).Width(w).Margin(0, 0, 0, 14).Padding(12, 0, 14, 0).Gap(10).Children(func() {
		prompt := func(words string) {
			ui.RichText(c,
				ui.Span{Text: "You", Font: Mono, Size: 11.5, Weight: 600, Color: k.Seal},
				ui.Span{Text: "   " + words, Font: k.face(), Size: 13.5, Color: k.Ink},
			).Wrap().MaxWidth(w).LineHeight(1.45)
		}
		drawSteps := func(steps []ChatStep) {
			for _, step := range steps {
				switch step.Kind {
				case "said":
					markdownIn(c, k, step.Text, w, k.face(), k.face(), 1.45, true)
				case "tool":
					if call := step.Call; call != nil {
						args := call.Args
						if args == "" && b.Light {
							args = "…"
						}
						ui.Column(c).Children(func() {
							ui.RichText(c,
								ui.Span{Text: "● ", Font: Mono, Size: 11.5, Color: k.InkSoft},
								ui.Span{Text: call.Tool, Font: Mono, Size: 11.5, Weight: 600, Color: k.Ink},
								ui.Span{Text: "(" + args + ")", Font: Mono, Size: 11.5, Color: k.InkSoft},
							).Wrap().MaxWidth(w).LineHeight(1.4)
							if call.Result != "" {
								// styles.css · .ctx-tool-result: ⎿ at .75, 6 apart, 2ch in (.look-log); 11px/1.4, 7.5em at most.
								ui.Row(c).Gap(6).Margin(0, 0, 0, 13.2).AlignItems(ui.Start).Children(func() {
									ui.Text(c, "⎿").Font(Mono).FontSize(11).LineHeight(1.4).Height(15.4).TextColor(k.Muted).Opacity(0.75)
									ui.Text(c, call.Result).Font(Mono).FontSize(11).LineHeight(1.4).
										TextColor(k.Muted).Wrap().MaxWidth(w - 20).MaxLines(5)
								})
							}
						})
					}
				}
			}
		}
		tPrompt, tReply, translated := s.translatedFor(a.ID, b.Ordinal)
		if isHarnessNotice(&b.Prompt) {
			ui.Text(c, noticeLine(b.Prompt)).Font(Mono).FontSize(11).Italic().TextColor(k.Muted).Wrap().MaxWidth(w)
		} else {
			words := p4TranscriptPrompt(b.Prompt, tPrompt, room.Facts, room.Names)
			// A room turn: each line it carried under its own tag (owner 12-16), the one that asked last.
			if !s.roomTurnSaid(a, b.Prompt, tPrompt, room, func(words, tag, username string) {
				p4RoomTag(c, k, tag, username)
				prompt(words)
			}) {
				if room.Facts != nil {
					p4RoomTag(c, k, room.Facts.Tag, "")
				}
				prompt(words)
			}
		}
		s.pictureStrip(c, k, a, picturesOfTurn(b, a.ID), w)
		s.stepsNote(c, k, m, &b, w)
		legs := ChatLegsOf(b)
		closing := -1
		for i := range legs {
			if legs[i].Fold.Answer != "" {
				closing = i
			}
		}
		for i, leg := range legs {
			if leg.Words != nil {
				prompt(*leg.Words)
			}
			drawSteps(leg.Fold.Steps)
			reply := leg.Fold.Answer
			if translated && i == closing && tReply != nil {
				reply = *tReply
			}
			if reply != "" {
				markdownIn(c, k, reply, w, k.face(), k.face(), 1.45, true)
			}
			drawSteps(leg.Fold.After)
		}
		if last {
			for _, q := range b.Queued {
				prompt(q + "  · queued")
			}
		}
		s.p4TranscriptRoomLines(c, k, a, w, room.Lines)
	})
}
