package app

import (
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
	case s.promptItem() != "":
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

const (
	promptBoxH         = 48
	promptNarrowBottom = 8
	// promptTrayRise is how far the phone's tray stands over the pill: its 8 gap, 32 chips and 6 inset.
	promptTrayRise = 8 + 32 + 6
)

func (s *Store) globalPrompt(c *ui.Context, k Ink, w, h, y float64) ui.Element {
	p := &s.pr
	s.askEar()
	s.askPresets()
	to, rows := s.promptTo()
	d := s.promptDraft(to)
	p.syncShown(to, d)
	s.followLine(to, d, rows)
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
	if to != "" {
		p.newPick = false // an agent in the box: an "@" new agent's pick is over
	}
	name, row := "", rowOf(rows, to)
	if to != "" {
		name = s.agentName(to, rows)
	}
	menu := s.liveMenu(to)
	waiting := to != "" && row.Status == "waiting"
	plan := planSend(*d, to, s.full, mentionIn(*d, to, rows))
	canSend := plan.Kind != "none" && !p.busy && !s.listening()
	pw := min(promptW, w-32)
	// Centred on the stage between its rails (w is that width): the roles rail stands at its left.
	x := s.roleRailShown + (w-pw)/2
	svc := c.Services()
	// A phone (global-prompt.css · max-width 700): the pill keeps one row, chip · words · 🎤 ·
	// Send; model · effort, the item and the tools float as a row of chips of their own, 8 over
	// the pill, while the box has the focus, listens or the tools are open (THE TRAY FLOATS).
	narrow := w <= 700 && !s.fullCol // the Active column is a desk's, however narrow
	p.narrow = narrow
	if narrow {
		// The phone's dock holds the pill 8 over the screen's foot (.cr-dock: padding-bottom 8).
		pw, x, y = w-16, 8, h-promptNarrowBottom-promptBoxH
		if k.sorbet != nil && w >= 360 {
			pw, x = w-2*sorbetMargin, sorbetMargin
		}
		x += s.roleRailShown // a narrow window's box starts beside the dock, not under it
	}
	// Words past one line grow the box up from where it stands, its foot kept (prompt_input.go);
	// the pill beside it keeps the foot's row.
	footY := y
	grow := min(p.grow, max(0, y-24))
	y -= grow
	focused := c.FocusWithin(p.inRef)
	sug := s.promptSuggestions(focused, *d, rows)
	// The agent's tune open from its chip keeps the tray up: a press on its dials takes the focus.
	tuning := to != "" && s.cards.tune.id == to
	trayUp := narrow && (focused || s.listening() || s.promptToolsShown(to, waiting, w) || tuning)
	p.trayUp = trayUp
	// One bar (full_active.go · oneBarOn): the pill of agents | artifacts stands at the box's left
	// on the chat page and in full view alike, in every look (gulp_pill.go); the box keeps the rest of the row.
	icons := s.oneBarOn()
	p.overLead = 0
	if icons {
		gap := float64(pillGap)
		if narrow {
			gap = pillGapNarrow
		}
		s.gulp.pillX = float32(x)
		s.promptPill(c, k, x, footY, focused)
		x, pw = x+pillW+gap, pw-pillW-gap
		if narrow {
			p.overLead = float32(pillW + gap)
		}
		s.gulp.words = p.inRef.Bounds(c)
	} else {
		steadyGap(c)
	}
	lift := 0.0 // --cr-tray-lift: what stands over the box stands over the tray too
	if trayUp {
		lift = 32 + 8
	}

	// Over the box, the nearest last.
	// What stands over the box (the wait choices, the toast, the pickers) is measured against the
	// renderer half a pixel lower than the box's own edge, which sits on the pixel as Chrome's does.
	over := ui.Column(c.Key("prompt-over")).Absolute().Left(float32(x)).Width(float32(pw)).Bottom(float32(h - y + 8 - 0.5 + lift)).Gap(8).PassThrough().Children(func() {
		s.promptNotes(c, k)
		s.promptPictures(c, k, d)
		// What Enter does with the words on the chat page: wait for an @, or go with what waits.
		if says := s.loosePreview(*d, rows); says != "" && to == "" && s.looseOn() && !sug.shown() && !p.newPick {
			shown := firstThatFits(loosePreviewWords(says),
				float32(pw)-24, func(t string) float32 { return wordsWidth(c, t, k.metaFace(), 12, 0) })
			ui.Row(c).AlignSelf(ui.Start).Height(22).Padding(0, 10).AlignItems(ui.Center).Radius(k.R(11)).
				Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).PassThrough().Key("loose-preview").Label(says).Children(func() {
				ui.Text(c, shown).Font(k.metaFace()).FontSize(12).TextColor(k.InkSoft).SingleLine().MaxWidth(max(1, float32(pw)-24)).PassThrough()
			})
		} else {
			steadyGap(c)
		}
		if p.toast != nil && time.Since(p.toast.at) < toastStay {
			// prompt-motion.css · .cr-prompt-sent: the card's paper in a hairline ring with the lift, 6 12 in,
			// 10 round, 12px/1.35 mono; who in the serif 600, 4 before the words; 520 at most, centred, its
			// foot 8 over the box (the column's gap is 8, its centring here a pixel low).
			ui.Row(c).AlignSelf(ui.Center).Height(28.2).MaxWidth(min(float32(pw), 520)).Margin(0, 0, 1, 0).Padding(0, 12).Gap(4).AlignItems(ui.Center).Radius(k.R(10)).
				Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1))).
				PassThrough().Key("prompt-sent").Label("Sent to " + p.toast.who + " " + p.toast.words).Children(func() {
				ui.Text(c, p.toast.who).Font(k.face()).FontSize(12).FontWeight(600).LineHeight(1.35).TextColor(k.Ink).NoWrap().PassThrough()
				ui.Text(c, " "+p.toast.words).Font(k.metaFace()).FontSize(12).LineHeight(1.35).TextColor(k.Ink).SingleLine().MaxWidth(min(float32(pw), 520) - 100).PassThrough()
			})
		} else {
			// The toast ages out on the clock, mid-press as like as not: its place stays (steady.go).
			steadyGap(c)
		}
		// The menu the agent waits on stands down while the bar's card holds its rows
		// (BarCards.tsx · BarWaitCard: the card carries them, the box's own stand down).
		held := s.m17.bar != nil && s.m17.bar.Kind == "agent" && s.m17.bar.ID == to
		if to != "" && !held {
			s.waitOver(c, k, to, name, row, pw)
		} else {
			p.waitShown = nil
			steadyGap(c)
		}
		if p.who {
			s.whoPicker(c, k, to, rows, harness, pw)
		}
		// Both reach over the pill at the box's left on a phone, as the agent's menu does.
		s.forwardBar(c, k, float32(pw), p.overLead)
		s.promptQuote(c, k, to, float32(pw), p.overLead)
		// The cards that need the person, nearest the box: there whatever the feed shows (artifact_entry.go).
		if s.needStripShown() && !sug.shown() {
			s.needStrip(c, k, float32(pw), p.overLead)
		} else {
			steadyGap(c)
		}
	})

	// prompt/global-prompt.css · .cr-prompt: a 1.5px inset ring, the seal's while the words have the focus,
	// and the box's two shadows.
	ring := k.Hair2
	if focused {
		ring = k.Seal
	}
	// Keyed as it is made: its drop state (DroppedFiles) is read before the children are.
	boxH := float32(promptBoxH + grow)
	box := ui.Row(c.Key("prompt")).Ref(&p.boxRef).Size(float32(pw), boxH).Padding(0, 6, 0, 8).Gap(8)
	s.chatTourMark("composer", box)
	if narrow {
		box.Padding(5, 5, 5, 8).Gap(4) // the design's inset: 🎤 and Send clear of the round end
	}
	// The whole box takes a dropped screenshot, chips and keys included, not only the words
	// (drop-zone.ts): into the draft, with the transcripts view's cue over the box while it hovers.
	// Words dragged in from another app are written into the draft, unsent (prompt_give.go).
	served := to != "" && s.p2ServedOf(to) != nil
	dataOver, dataFiles := takesDrops(box, func(d dropped) { s.giveDropped(to, name, d) })
	fileOver := box.FileDragOver() || p.dropHeld
	dropOver := fileOver || dataOver
	if files := box.DroppedFiles(); files != nil {
		s.promptDropped(to, name, files)
	}
	dropWords := !fileOver && !dataFiles
	// POI's VI: one sunken frame, no outer shadow, and the corner marks while it has the focus.
	frame := box.AlignItems(ui.Center).Radius(k.R(24)).Background(k.Card)
	if grow > 0 {
		// Lines of words: the chips, 🎤 and Send keep the foot's row, as a messenger's do; the
		// words' field stands as far from the foot as one line of it stood.
		frame.AlignItems(ui.End).Padding(0, 6, (promptBoxH-promptLineH)/2, 8)
		if narrow {
			frame.Padding(5, 5, (promptBoxH-promptLineH)/2, 8)
		}
	}
	// footRow centres a control of height bh on the words' last line while they run to lines.
	footRow := func(e ui.Element, bh float32) {
		if grow > 0 {
			e.Margin(0, 0, max(0, (promptLineH-bh)/2), 0)
		}
	}
	// Where the box is drawn (the menus line up under it). Handed to Panel rather than chained:
	// an element keeps only its last Draw, and a second one dropped the glass tint.
	record := func(_ *ui.Painter, r ui.Rect) { p.boxX = r.X }
	if k.VI != nil && k.VI.Shape.Shadow == "none" {
		// On glass the frame is the prompt's glass layer (Panel), over the sunken edge.
		frame = k.focusMarks(k.Panel(k.sunken(frame), "prompt", record), focused)
	} else if k.sorbet != nil {
		frame = frame.Draw(record).Radius(k.R(17)).InsetShadow(0, 0, 0, 1, ring).Shadow(0, 5, 14, 0, k.shadow(k.sorbet.shadow))
	} else {
		frame = frame.Draw(record).InsetShadow(0, 0, 0, 1.5, ring).Shadow(0, 8, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.2))).Shadow(0, 1, 3, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1)))
	}
	chatSlot := icons && to == ""
	// The new agent's model · effort stands in the box as an agent's own does, once a harness is
	// picked; the chat page's box that speaks to nobody (loose words wait) has none.
	tuneShown := !chatSlot || p.newPick
	placed := At(frame.Children(func() {
		// The one bar has no agent chip, on a desk as on a phone (owner 12-18, L276: 桌面跟手机一样):
		// the full view's head and "Reply to …" name the agent, the capsule's agents list turns to another.
		if !chatSlot && !icons {
			s.promptChip(c, k, to, name, row, harness)
		} else {
			// A new agent picked ("@", + NEW) is worn by the capsule's agents half (dock_merged.go).
			steadyGap(c)
		}
		if !narrow && tuneShown {
			s.promptTune(c, k, to, harness, w, h)
		}
		if !narrow && !chatSlot {
			if it := s.attachedItem(to); it != nil {
				s.itemRefChip(c, k, *it, float32(pw))
			}
		}
		s.promptInput(c, k, to, name, row, menu, waiting, d, svc, sug, rows)
		if !narrow {
			s.promptTray(c, k, to, waiting, w, svc)
		}
		bw, bh, br, ic := float32(32), float32(24), float32(6), float32(13)
		if narrow {
			bw, bh, br, ic = 36, 28, 8, 16 // global-prompt.css · max-width 700: 36×28, 8 round, icons 16
		}
		if k.sorbet != nil {
			bw, bh, br, ic = sorbetActionH, sorbetActionH, sorbetActionR, 18
		}
		if p.ear.avail {
			mic := ui.Box(c).Size(bw, bh).Shrink(0).Radius(k.R(br)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				k.Glyph(c, "mic", k.Ink, ic)
			}).Key("tray-mic").OnClick(func() { s.toggleEar(to) })
			footRow(mic, bh)
			if s.listening() {
				mic.Background(k.Wait).Label("Stop dictating").Tooltip("Stop: the words go into the prompt")
			} else {
				mic = k.raised(mic.Background(k.Card)).Label("Dictate").Tooltip("Dictate into the prompt")
				if narrow {
					mic.Border(1, k.Rule) // .cr-btn.sm.voice-mic: the button's rule round it
				}
			}
		}
		labelled := !narrow && k.monoLabels() && k.VI != nil && k.VI.Shape.Square
		if labelled {
			bw, ic = 64, 12 // a word beside the mark, as POI's controls carry their name
		}
		send := ui.Box(c).Size(bw, bh).Shrink(0).Radius(k.R(br)).Background(k.Gold).AlignItems(ui.Center).Justify(ui.Center).Gap(5).Children(func() {
			if labelled {
				// The mark and its name side by side (a Box stacks its children).
				ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
					k.Glyph(c, "send", k.OnGold, ic)
					ui.Text(c, "SEND").Font(Mono).FontSize(10).FontWeight(600).LetterSpacing(0.8).TextColor(k.OnGold).NoWrap()
				})
				return
			}
			k.Glyph(c, "send", k.OnGold, ic)
		}).Key("prompt-send").Label("Send")
		footRow(send, bh)
		if narrow {
			// The keyboard goes as the press lands, and the box moves with it (owner 12-10:
			// 点发送会先释放键盘，才能真的点到): send on the press, not on its release.
			if send.PressedInside() && canSend {
				s.promptSubmit(to, rows)
			}
		} else {
			send.OnClick(func() {
				if canSend {
					s.promptSubmit(to, rows)
				}
			})
		}
		if to != "" {
			send.Tooltip("Send (Enter)")
		} else {
			send.Tooltip("Make the agent (Enter)")
		}
		if !canSend {
			send.Opacity(0.45)
		}
		if dropOver {
			s.promptDropCue(c, k, float32(pw), boxH, 24, served, dropWords)
		} else {
			steadyGap(c)
		}
	}), x, y)
	// A press in the box, or on what stands over it (the who-picker, the menus), keeps the bar's
	// card: the box speaks to its agent (BarCards.tsx · KEEPS).
	s.m17.barKeeps = append(s.m17.barKeeps, over, placed)
	// The phone's tray: its chips 8 over the pill, packed from the left (model · effort, the item,
	// ^, then what ^ opens), see-through between them; its place kept while it is not there.
	if trayUp {
		// It runs past the pill to the screen's edges (left/right -8, 6 8 inside for the chips'
		// shadows) and swipes sideways with no scrollbar: a chip cut at the edge says there is more.
		At(ui.ScrollHorizontal(c).Size(float32(w), 32+12).Padding(6, 8).Gap(6).AlignItems(ui.End).Scrollbars(false).KeepFocus().Key("prompt-tray").Children(func() {
			if tuneShown {
				s.promptTune(c, k, to, harness, w, h)
			} else {
				steadyGap(c)
			}
			if it := s.attachedItem(to); it != nil {
				s.itemRefChip(c, k, *it, float32(pw))
			}
			s.promptTrayPhone(c, k, to, waiting, w, svc)
		}), s.roleRailShown, y-8-32-6)
	} else {
		steadyGap(c)
	}
	// The new agent's tune menu rises from its chip (riseOver: 6 over the chip's top; the chip
	// sits 11 in the box, or 8 over it in the phone's tray). It never runs past the stage's head:
	// the list scrolls under it (rise-anchor.ts · riseStyle's maxHeight).
	if p.tuneOpen && to == "" && tuneShown && p.tuneDrawn {
		top := y + 11
		if narrow {
			top = y - 8 - 32
		}
		s.p2TuneMenu(c, k, harness, float32(x)+p.tuneX, float32(h-top+6), float32(top)-14)
	}
	// The agent's own tune, opened from its chip in a phone's tray, rises over the tray as the new
	// agent's does: the tray's strip would clip it (owner 12-19 L357).
	if trayUp && to != "" {
		top := y - 8 - 32
		s.cardTunePanel(c, k, to, float32(x), float32(h-top+6), float32(top)-14)
	}
	// The names an "@…" or "#…" could become, over everything (.cr-prompt-menu · z-index 200).
	s.promptSuggestList(c, k, sug, x, y, w, h)
	return placed
}

// promptChip is who the words go to: the agent's face and name (a tap chooses who, × lets go), or ＋ harness.
func (s *Store) promptChip(c *ui.Context, k Ink, to, name string, row whoRow, harness string) {
	p := &s.pr
	toggle := func() { p.who, p.tuneOpen, p.whoQuery, p.whoAt = !p.who, false, "", "" }
	if to == "" {
		// global-prompt.css · .cr-prompt-harness: 5px 8px round a 24 face (the dashed one 6 more
		// before the words), 600 11.5px.
		// A phone draws it 30 tall, 0 10 in, its face 22 and its words 11 (global-prompt.css · max-width 700).
		ht, face, fs, gap, pad := float32(34), float32(24), float32(11.5), float32(4), [4]float32{5, 8, 5, 8}
		if p.narrow {
			// display: block there: no flex gap, the face 6 before the words.
			ht, face, fs, gap, pad = 30, 22, 11, 0, [4]float32{0, 10, 0, 4}
		}
		tapFeel(ui.Row(c).Height(ht).Shrink(0).Padding(pad[0], pad[1], pad[2], pad[3]).Gap(gap).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Paper2).Children(func() {
			// .pf-chip-face.pf-new: a 1.5px dashed ring in the muted ink, the mark at 76%.
			ui.Box(c).Size(face, face).Radius(k.R(face/2)).Margin(0, 6, 0, 0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				p2DashedRing(c, face, 1.5, k.Muted).Absolute().Left(0).Top(0) // Chrome's short dashes
				newFace(c, harness, face*0.76)
			})
			ui.Text(c, "＋ "+harness+" ▾").Font(Mono).FontSize(fs).FontWeight(600).LetterSpacing(fs * 0.02).TextColor(k.InkSoft).NoWrap()
		}).Key("prompt-harness").Label("New "+harness+" agent · choose what it runs").
			Tooltip("What the new agent runs — or open a shell").OnClick(toggle), k.Ink, k.R(999))
		return
	}
	// prompt-face.css · .cr-prompt-to.pf-chip: 2px in on the left only; the who 2 short of the ×.
	// A phone draws it 30 tall, 3 in, its × a thumb's 32 square at its end (global-prompt.css · max-width 700).
	ht, left := float32(28), float32(2)
	if p.narrow {
		ht, left = 30, 3
	}
	ui.Row(c).Height(ht).Padding(0, 0, 0, left).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Paper2).
		Tooltip("Prompts go to " + name).Children(func() {
		tapFeel(ui.Row(c).Gap(7).Padding(0, 2, 0, 0).AlignItems(ui.Center).Children(func() {
			if !s.agentsChatOn() || s.slipAgent(to) == nil {
				ui.Box(c).Size(24, 24).Radius(k.R(12)).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Padding(1.2).Children(func() {
					s.agentFace(c, k, to, HarnessOf(row.Preset), row.Status, row.Orch, 21.6, "mini")
				})
			}
			ui.Text(c, name).Font(k.face()).FontSize(13).FontWeight(900).TextColor(k.Ink).NoWrap()
		}).Key("prompt-who").Label(name+" · choose who the words go to").OnClick(toggle), k.Ink, 0)
		var x ui.Element
		if p.narrow {
			x = ui.Box(c).Size(32, 32).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(k.Muted)
			})
		} else {
			x = ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(k.Muted)
		}
		tapFeel(x.Key("prompt-off").Label("Stop prompting "+name).
			Tooltip("Prompt nobody: a new agent takes it").OnClick(func() { s.letGo(to) }), k.Ink, 0)
	})
}

// promptNotes is what the box has to say: an error, an answer that did not land, the ear's words.
func (s *Store) promptNotes(c *ui.Context, k Ink) {
	p := &s.pr
	note := func(text string, col ui.Color, key string) {
		ui.Text(c, text).Font(Mono).FontSize(11).TextColor(col).Padding(4, 12).Radius(k.R(8)).Background(k.Card).
			InsetShadow(0, 0, 0, 1, k.Hair2).AlignSelf(ui.Start).MaxWidth(720).PassThrough().Key(key).Label(text)
	}
	// What went wrong stays until it is read: it lies over the conversation and the pager, so a × takes it away.
	closable := func(text string, key string, gone func()) {
		ui.Row(c.Key(key)).AlignSelf(ui.Start).MaxWidth(720).Padding(4, 4, 4, 12).Gap(6).AlignItems(ui.Start).Radius(k.R(8)).Background(k.Card).
			InsetShadow(0, 0, 0, 1, k.Hair2).Label(text).Children(func() {
			ui.Text(c, text).Font(Mono).FontSize(11).TextColor(k.Wait).Shrink(1).MinWidth(0)
			tapFeel(ui.Box(c).Size(20, 16).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Key(key+"-off").Label("Dismiss").OnClick(gone), k.Ink, k.R(4)).Children(func() {
				ui.Text(c, "×").Font(Mono).FontSize(13).LineHeight(1).TextColor(k.Muted)
			})
		})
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
	if failed := s.failedNow(); failed != "" {
		note(failed, k.Wait, "prompt-failed")
	} else {
		steadyGap(c)
	}
	if p.err != "" {
		closable(p.err, "prompt-error", func() { p.err = "" })
	} else {
		steadyGap(c)
	}
}

// promptTune is model · effort: the agent's own tune (card_tune.go), or the new agent's chip.
func (s *Store) promptTune(c *ui.Context, k Ink, to, harness string, w, h float64) {
	p := &s.pr
	if to != "" {
		s.cardTune(c, k, to, float32(w), float32(h))
		return
	}
	offer := s.offerOf(harness)
	if offer == nil {
		steadyGap(c)
		return
	}
	label := newTuneLabel(offeredPick(p.tunes[harness], offer, s.promptGateway()), offer, s.promptGateway())
	// global-prompt.css · .cr-prompt-tune: 26 tall (a phone's thumb 32), a seal dot, the words and the caret.
	// Open, it is ringed in the soft ink and reads in the seal (.cr-prompt-tune[aria-expanded='true']).
	ring, fg := k.Hair2, k.Ink
	if p.tuneOpen {
		ring, fg = k.InkSoft, k.Seal
	}
	// A phone's is a thumb's 32 whose 2px border is transparent and its paper clipped inside it
	// (.cr-btn): 28 drawn, 2 clear all round.
	ht, m := float32(26), float32(0)
	if w <= 700 {
		ht, m = 28, 2
	}
	tune := tapFeel(ui.Row(c).Height(ht).Margin(m).Shrink(0).Padding(0, 10, 0, 9).Gap(5).Radius(k.R(ht/2)).Background(k.Card).InsetShadow(0, 0, 0, 1, ring).AlignItems(ui.Center).
		Draw(func(_ *ui.Painter, r ui.Rect) { p.tuneX, p.tuneDrawn = r.X-p.boxX, true }).Children(func() {
		ui.Box(c).Size(6, 6).Radius(k.R(3)).Background(k.Seal)
		ui.Text(c, label+" ▾").Font(Mono).FontSize(11).FontWeight(600).LetterSpacing(0.22).TextColor(fg).NoWrap()
	}).Key("prompt-tune").Label("The new agent's model and effort: "+label).
		Tooltip("The model and effort the new agent starts on — default leaves them to the harness").
		OnClick(func() {
			p.tuneOpen, p.who = !p.tuneOpen, false
			// Each opening starts the list fresh, as ModelList does when the menu mounts.
			p.tuneQuery, p.tuneAll = "", false
		}), k.Ink, k.R(ht/2))
	if m > 0 {
		p3TrayLift(k, tune)
	}
}
