package app

import (
	"path"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

// The global prompt's box (prompt/GlobalPrompt.tsx): the chip (who the words
// go to; a tap chooses who, × lets go), model · effort, the item riding the
// words, the words, the tools behind ^ (📎, 🔊, the agent's keys), the mic and
// Send. Over it: the menu the agent waits on, the who-picker, the new agent's
// tune, the pictures, what was just sent and what went wrong.

// stopWord is the stop the box's words are read at (prompt-words.ts · wordsStop).
func (s *Store) stopWord() string {
	switch {
	case s.item != "":
		return "item"
	case s.stop == StopDevices:
		return "devices"
	case s.stop == StopWorkspaces:
		return "workspaces"
	case s.stop == StopArtifacts:
		return "artifacts"
	}
	return "crew"
}

// syncShown keeps the box's words and the draft in step: the box shows the words, the pictures ride at the end.
func (p *promptBox) syncShown(to string, d *string) {
	switch {
	case p.bufFor != to || !p.bufSet:
		p.bufFor, p.bufSet, p.shown = to, true, shownWords(*d)
	case p.shown != p.lastShown:
		*d = withShownWords(*d, p.shown)
	default:
		p.shown = shownWords(*d)
	}
	p.lastShown = p.shown
}

func (s *Store) globalPrompt(c *ui.Context, k Ink, w, h, y float64) {
	p := &s.pr
	s.askEar()
	s.askPresets()
	to, rows := s.promptTo()
	d := s.promptDraft(to)
	p.syncShown(to, d)
	// A row's key typed into an empty box answers the menu the agent waits on (WaitChoices.tsx).
	if to != "" && p.waitKey == "" && utf8.RuneCountInString(*d) == 1 && !p.who && s.waitKeyed(to, *d) {
		*d, p.shown, p.lastShown = "", "", ""
	}
	p.waitKey = *d
	if jsTrim(*d) != "" {
		p.who = false
	}
	if !p.who {
		p.whoFocused = false
	}
	harness := s.promptHarness()
	name, row := "", rowOf(rows, to)
	if to != "" {
		name = s.agentName(to, rows)
	}
	menu := s.liveMenu(to)
	waiting := to != "" && row.Status == "waiting"
	plan := planSend(*d, to, s.full, mentionTarget(*d, rows))
	canSend := plan.Kind != "none" && !p.busy && !s.listening()
	pw := min(promptW, w-32)
	x := (w - pw) / 2
	svc := c.Services()

	// Over the box, the nearest last.
	// What stands over the box (the wait choices, the toast, the pickers) is measured against the
	// renderer half a pixel lower than the box's own edge, which sits on the pixel as Chrome's does.
	ui.Column(c).Absolute().Left(float32(x)).Width(float32(pw)).Bottom(float32(h - y + 8 - 0.5)).Gap(8).PassThrough().Children(func() {
		s.promptNotes(c, k)
		s.promptPictures(c, k, d)
		if p.toast != nil && time.Since(p.toast.at) < toastStay {
			// prompt-motion.css · .cr-prompt-sent: the card's paper in a hairline ring with the lift, 6 12 in,
			// 10 round, 12px/1.35 mono; who in the serif 600, 4 before the words; 520 at most, centred, its
			// foot 8 over the box (the column's gap is 8, its centring here a pixel low).
			ui.Row(c).AlignSelf(ui.Center).Height(28.2).MaxWidth(min(float32(pw), 520)).Margin(0, 0, 1, 0).Padding(0, 12).Gap(4).AlignItems(ui.Center).Radius(10).
				Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 28, 0, ui.RGB(40, 30, 15).Alpha(0.1)).
				PassThrough().Key("prompt-sent").Label("Sent to " + p.toast.who + " " + p.toast.words).Children(func() {
				ui.Text(c, p.toast.who).Font(Serif).FontSize(12).FontWeight(600).LineHeight(1.35).TextColor(k.Ink).NoWrap().PassThrough()
				ui.Text(c, " "+p.toast.words).Font(Mono).FontSize(12).LineHeight(1.35).TextColor(k.Ink).SingleLine().MaxWidth(min(float32(pw), 520) - 100).PassThrough()
			})
		} else {
			// The toast ages out on the clock, mid-press as like as not: its place stays (steady.go).
			steadyGap(c)
		}
		// The menu the agent waits on stands down while the bar's card holds its rows
		// (BarCards.tsx · BarWaitCard: the card carries them, the box's own stand down).
		held := s.m17.bar != nil && s.m17.bar.Kind == "agent" && s.m17.bar.ID == to
		if to != "" && !held {
			if v := s.waitViewOf(to); v != nil {
				s.waitBox(c, k, to, name, row, v, pw)
			} else {
				steadyGap(c)
			}
		} else {
			steadyGap(c)
		}
		if p.who {
			s.whoPicker(c, k, to, rows, harness, pw)
		}
	})

	// prompt/global-prompt.css · .cr-prompt: a 1.5px inset ring, the seal's while the words have the focus,
	// and the box's two shadows.
	ring := k.Hair2
	if c.FocusWithin(p.inRef) {
		ring = k.Seal
	}
	At(ui.Row(c).Size(float32(pw), 48).Padding(0, 6, 0, 8).Gap(8).AlignItems(ui.Center).Radius(24).Background(k.Card).
		InsetShadow(0, 0, 0, 1.5, ring).Shadow(0, 8, 28, 0, ui.RGB(40, 30, 15).Alpha(0.2)).Shadow(0, 1, 3, 0, ui.RGB(40, 30, 15).Alpha(0.1)).Children(func() {
		s.promptChip(c, k, to, name, row, harness)
		if to != "" {
			// model · effort: the one tune button, aimed at this agent (card_tune.go).
			s.cardTune(c, k, to, float32(w), float32(h))
		} else if offer := s.offerOf(harness); offer != nil {
			label := newTuneLabel(offeredPick(p.tunes[harness], offer, s.promptGateway()), offer, s.promptGateway())
			// global-prompt.css · .cr-prompt-tune: 26 tall, a seal dot, the words and the caret.
			// Open, it is ringed in the soft ink and reads in the seal (.cr-prompt-tune[aria-expanded='true']).
			ring, fg := k.Hair2, k.Ink
			if p.tuneOpen {
				ring, fg = k.InkSoft, k.Seal
			}
			ui.Row(c).Height(26).Padding(0, 10, 0, 9).Gap(5).Radius(13).Background(k.Card).InsetShadow(0, 0, 0, 1, ring).AlignItems(ui.Center).
				Draw(func(_ *ui.Painter, r ui.Rect) { p.tuneX = r.X - p.boxX }).Children(func() {
				ui.Box(c).Size(6, 6).Radius(3).Background(k.Seal)
				ui.Text(c, label+" ▾").Font(Mono).FontSize(11).FontWeight(600).LetterSpacing(0.22).TextColor(fg).NoWrap()
			}).Key("prompt-tune").Label("The new agent's model and effort: " + label).
				Tooltip("The model and effort the new agent starts on — default leaves them to the harness").
				OnClick(func() { p.tuneOpen = !p.tuneOpen; p.who = false })
		}
		if it := s.attachedItem(to); it != nil {
			s.itemRefChip(c, k, *it, float32(pw))
		}
		s.promptInput(c, k, to, name, row, menu, waiting, d, svc)
		s.promptTray(c, k, to, waiting, w, svc)
		if p.ear.avail {
			mic := ui.Box(c).Size(32, 24).Radius(6).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				Glyph(c, "mic", k.Ink, 13)
			}).Key("tray-mic").OnClick(func() { s.toggleEar(to) })
			if s.listening() {
				mic.Background(k.Wait).Label("Stop dictating").Tooltip("Stop: the words go into the prompt")
			} else {
				mic.Background(k.Card).Border(1, k.Rule).Label("Dictate").Tooltip("Dictate into the prompt")
			}
		}
		send := ui.Box(c).Size(32, 24).Radius(6).Background(k.Gold).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			Glyph(c, "send", k.Ink, 13)
		}).Key("prompt-send").Label("Send").OnClick(func() {
			if canSend {
				s.promptSubmit(to, rows)
			}
		})
		if to != "" {
			send.Tooltip("Send (Enter)")
		} else {
			send.Tooltip("Make the agent (Enter)")
		}
		if !canSend {
			send.Opacity(0.45)
		}
	}), x, y).Key("prompt").Draw(func(_ *ui.Painter, r ui.Rect) { p.boxX = r.X })
	// The new agent's tune menu rises from its chip (riseOver: 6 over the chip's top; the chip sits 11 in).
	if p.tuneOpen && to == "" && p.tuneX > 0 {
		s.p2TuneMenu(c, k, harness, float32(x)+p.tuneX, float32(h-y-11+6))
	}
}

// promptChip is who the words go to: the agent's face and name (a tap chooses who, × lets go), or ＋ harness.
func (s *Store) promptChip(c *ui.Context, k Ink, to, name string, row whoRow, harness string) {
	p := &s.pr
	toggle := func() { p.who, p.tuneOpen, p.whoQuery, p.whoAt = !p.who, false, "", "" }
	if to == "" {
		// global-prompt.css · .cr-prompt-harness: 5px 8px round a 24 face (the dashed one 6 more
		// before the words), 600 11.5px.
		ui.Row(c).Height(34).Padding(5, 8).Gap(4).AlignItems(ui.Center).Radius(999).Background(k.Paper2).Children(func() {
			// .pf-chip-face.pf-new: a 1.5px dashed ring in the muted ink, the mark at 76%.
			ui.Box(c).Size(24, 24).Radius(12).Margin(0, 6, 0, 0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				p2DashedRing(c, 24, 1.5, k.Muted).Absolute().Left(0).Top(0) // Chrome's short dashes
				newFace(c, harness, 24*0.76)
			})
			ui.Text(c, "＋ "+harness+" ▾").Font(Mono).FontSize(11.5).FontWeight(600).LetterSpacing(0.23).TextColor(k.InkSoft).NoWrap()
		}).Key("prompt-harness").Label("New " + harness + " agent · choose what it runs").
			Tooltip("What the new agent runs — or open a shell").OnClick(toggle)
		return
	}
	// prompt-face.css · .cr-prompt-to.pf-chip: 2px in on the left only; the who 2 short of the ×.
	ui.Row(c).Height(28).Padding(0, 0, 0, 2).AlignItems(ui.Center).Radius(999).Background(k.Paper2).
		Tooltip("Prompts go to " + name).Children(func() {
		ui.Row(c).Gap(7).Padding(0, 2, 0, 0).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(24, 24).Radius(12).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Padding(1.2).Children(func() {
				Avatar(c, FaceOf(to, HarnessOf(row.Preset), row.Status, row.Orch, "mini"), 21.6)
			})
			ui.Text(c, name).Font(Serif).FontSize(13).FontWeight(900).TextColor(k.Ink).NoWrap()
		}).Key("prompt-who").Label(name + " · choose who the words go to").OnClick(toggle)
		ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(k.Muted).Key("prompt-off").Label("Stop prompting " + name).
			Tooltip("Prompt nobody: a new agent takes it").OnClick(func() { s.letGo(to) })
	})
}

// promptNotes is what the box has to say: an error, an answer that did not land, the ear's words.
func (s *Store) promptNotes(c *ui.Context, k Ink) {
	p := &s.pr
	note := func(text string, col ui.Color, key string) {
		ui.Text(c, text).Font(Mono).FontSize(11).TextColor(col).Padding(4, 12).Radius(8).Background(k.Card).
			InsetShadow(0, 0, 0, 1, k.Hair2).AlignSelf(ui.Start).MaxWidth(720).PassThrough().Key(key).Label(text)
	}
	if p.attaching > 0 {
		note("attaching…", k.InkSoft, "prompt-attaching")
	} else {
		steadyGap(c)
	}
	if s.listening() && jsTrim(p.ear.heard) != "" {
		note("… "+jsTrim(p.ear.heard), k.InkSoft, "prompt-heard")
	} else {
		steadyGap(c)
	}
	if p.failed != "" && time.Since(p.failAt) < waitFailed {
		note(p.failed, k.Wait, "prompt-failed")
	} else {
		steadyGap(c)
	}
	if p.err != "" {
		note(p.err, k.Wait, "prompt-error")
	} else {
		steadyGap(c)
	}
}

// promptPictures is the draft's pictures, each with its ×: the box shows the words, the paths ride along.
func (s *Store) promptPictures(c *ui.Context, k Ink, d *string) {
	tokens := pictureTokens(*d)
	if len(tokens) == 0 {
		steadyGap(c)
		return
	}
	ui.Row(c).Gap(6).Children(func() {
		for _, t := range tokens {
			p := imagePathTokens([]rune(t))[0].path
			ui.Row(c).Height(24).Padding(0, 4, 0, 8).Gap(4).AlignItems(ui.Center).Radius(6).Background(k.Card).
				InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
				ui.Text(c, path.Base(p)).Font(Mono).FontSize(10).TextColor(k.InkSoft).NoWrap().MaxWidth(160)
				ui.Text(c, "×").Font(Mono).FontSize(12).TextColor(k.Muted).Key("pic-off-" + p).Label("Remove " + path.Base(p)).
					OnClick(func() { *d = withoutPicture(*d, p) })
			})
		}
	})
}
