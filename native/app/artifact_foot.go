package app

import (
	"strconv"

	"github.com/egoist/mygo/ui"
)

// THE STATE BAR AT AN ARTIFACT'S FOOT (owner 12-24, design docs/artifact-open-design-2026-12-24).
//
// One bar under the page says what this card wants of the person, where the thumb is: the
// agent's ask with Decline and the way to hand it back, the artifact's versions and feedback,
// or both. It stands where three things stood: the strip over a handed-over card's page, the
// feedback bar over an artifact's, and a phone's own feedback bar. A card that asks nothing has
// no bar. It is no prompt box: nothing typed here goes to an agent.
//
//	wide    Atlas needs you · read v2      ‹ v2 of 3 ›  2 open   [Comment] [Mark] [Feedback] [Decline] [Hand back to read]
//	narrow  Atlas needs you · read v2                                                  ‹ 1 / 3 ›  [Decline]
//	        ‹ v2 / 3 ›                                                     [Feedback · 2] [Hand back to read]
//
// What the agent asks is read whole: on a wide card whose keys leave it no room, it stands on a line
// of its own over them, as on a narrow one (owner 12-27: it read "Claude n…").
//
// With several cards waiting, ‹ 1 / 3 › steps through them, and handing one back shows the next.

const (
	footRowH   = 44
	footWordsH = 40
)

// footPaint is the bar's colors: the look's waiting fill while the card is handed over, paper otherwise.
type footPaint struct {
	bg, ink, soft, quiet, line, strong, onStrong ui.Color
}

func footPaintOf(k Ink, asked bool) footPaint {
	if asked {
		return footPaint{bg: k.WaitFill, ink: k.OnWait, soft: k.OnWait.Alpha(0.75), quiet: ui.Transparent, line: k.OnWait.Alpha(0.55), strong: k.OnWait, onStrong: k.WaitFill}
	}
	return footPaint{bg: k.Paper2, ink: k.Ink, soft: k.Muted, quiet: k.Card, line: k.Hair2, strong: k.Ink, onStrong: k.Card}
}

// footKey is one of the bar's keys: `say` is its name for a reader, `label` what it shows.
func footKey(c *ui.Context, k Ink, p footPaint, key, label, say, tip string, tall float32, strong bool, do func()) {
	bg, fg, line := p.quiet, p.ink, p.line
	if strong {
		bg, fg, line = p.strong, p.onStrong, p.strong
	}
	row := ui.Row(c.Key(key)).Height(tall).Padding(0, 11).Radius(k.R(tall/2)).Shrink(0).KeepFocus().AlignItems(ui.Center).
		Background(bg).InsetShadow(0, 0, 0, 1, line).Label(say)
	if tip != "" {
		row = row.Tooltip(tip)
	}
	tapButton(row.Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(12).FontWeight(600).TextColor(fg).NoWrap()
	}), fg, k.R(tall/2), false, do)
}

// footStep is one arrow of a stepper.
func footStep(c *ui.Context, k Ink, p footPaint, key, glyph, label string, size float32, disabled bool, do func()) {
	tapButton(ui.Box(c.Key(key)).Size(size, size).Shrink(0).KeepFocus().AlignItems(ui.Center).Justify(ui.Center).Label(label).Children(func() {
		ui.Text(c, glyph).Font(Sans).FontSize(16).TextColor(p.ink)
	}), p.ink, k.R(size/2), disabled, do)
}

// handoffAt is where the card stands among the cards that need the person, and how many there are.
func (s *Store) handoffAt(id string) (int, int) {
	for i := range s.handoffs {
		if s.handoffs[i].CardID == id {
			return i, len(s.handoffs)
		}
	}
	return -1, len(s.handoffs)
}

// footHandBack hands the card back and, when others still wait, shows the next of them: the
// person clears the line without going back to the chat for each (owner 12-24).
func (s *Store) footHandBack(id, outcome string) {
	at, n := s.handoffAt(id)
	var next *handoff
	if at >= 0 && n > 1 {
		h := s.handoffs[(at+1)%n]
		next = &h
	}
	s.handBack(id, outcome)
	if next != nil {
		s.openHandoff(*next)
	}
}

// artifactFoot draws the state bar with its foot at h and answers the room it took: 0 for a
// card that asks nothing of this person. The page and the feedback panel stand over it.
func (s *Store) artifactFoot(c *ui.Context, k Ink, card Card, w, h float32) float32 {
	ask := s.handoffOf(card.ID)
	phone := deskPhone(c)
	var det *deskDetail
	if card.Artifact != nil {
		det = s.deskDetailFor(card, phone)
	}
	if ask == nil && det == nil {
		return 0
	}
	narrow := phone || w < handoffStripWide
	p := footPaintOf(k, ask != nil)
	d := &s.artDesk
	id := card.ID
	keyH, stepD := float32(28), float32(24)
	if narrow {
		keyH, stepD = 34, 34
	}

	words := d.said[id]
	if ask != nil {
		words = ask.AgentName + " needs you · " + ask.Reason
	}
	version := func() {
		if det == nil {
			return
		}
		shown := card.Artifact.Version
		footStep(c, k, p, "artifact-older-"+id, "‹", "Older version", stepD, shown <= 1, func() { s.deskShow(card, shown-1) })
		said, col := "v"+strconv.Itoa(shown)+" of "+strconv.Itoa(det.Head), p.ink
		if narrow {
			said = "v" + strconv.Itoa(shown) + " / " + strconv.Itoa(det.Head)
		} else if shown < det.Head {
			said += " · older, read only"
			if ask == nil {
				col = k.Wait
			}
		}
		ui.Text(c, said).Font(Mono).FontSize(11.5).FontWeight(600).TextColor(col).NoWrap()
		footStep(c, k, p, "artifact-newer-"+id, "›", "Newer version", stepD, shown >= det.Head, func() { s.deskShow(card, shown+1) })
		if !narrow {
			ui.Text(c, strconv.Itoa(deskOpenOn(det, shown))+" open").Font(Sans).FontSize(11.5).TextColor(p.soft).NoWrap()
		}
	}
	line := func() {
		at, n := s.handoffAt(id)
		if at < 0 || n < 2 {
			return
		}
		footStep(c, k, p, "foot-line-back", "‹", "The one before, of those that need you", stepD, at == 0, func() { s.openHandoff(s.handoffs[at-1]) })
		ui.Text(c, strconv.Itoa(at+1)+" / "+strconv.Itoa(n)).Font(Mono).FontSize(11.5).FontWeight(600).TextColor(p.ink).NoWrap()
		footStep(c, k, p, "foot-line-next", "›", "The next that needs you", stepD, at == n-1, func() { s.openHandoff(s.handoffs[at+1]) })
	}
	feedback := func() {
		if det == nil {
			return
		}
		if phone {
			if d.open[id] {
				return // the sheet's own head closes it (artifact_desk_phone.go)
			}
			label := "Feedback"
			if n := deskOpenOn(det, card.Artifact.Version); n > 0 {
				label += " · " + strconv.Itoa(n)
			}
			footKey(c, k, p, "artifact-feedback-"+id, label, label, "", keyH, false, func() { s.openPhoneDesk(id) })
			return
		}
		footKey(c, k, p, "artifact-comment-"+id, "Comment", "Comment", "Comment on the selected text, or on the whole artifact", keyH, false, func() { s.deskComment(card) })
		if s.pageMarks(card) && !d.marking[id] {
			footKey(c, k, p, "artifact-mark-"+id, "Mark", "Mark", "Drag a box over part of the page and comment on it", keyH, false, func() { s.deskMarkStart(card) })
		}
		label := "Feedback"
		if d.open[id] {
			label = "Hide feedback"
		}
		footKey(c, k, p, "artifact-feedback-"+id, label, label, "The comments on this version", keyH, false, func() {
			d.init()
			d.open[id] = !d.open[id]
		})
	}
	decline := func() {
		if ask == nil {
			return
		}
		footKey(c, k, p, "handoff-decline", "Decline", "Decline", "Tell "+ask.AgentName+" you will not do this", keyH, false, func() { s.footHandBack(id, handBackDecline) })
	}
	main := func() {
		if ask != nil {
			// An artifact handed over comes back for its agent to read the feedback (artifact_desk.go).
			back, tip := "Done, hand back", "You did it: "+ask.AgentName+" carries on"
			if card.Artifact != nil {
				back, tip = "Hand back to read", ask.AgentName+" reads your comments and goes on"
			}
			footKey(c, k, p, "handoff-done", back, back+" to "+ask.AgentName, tip, keyH, true, func() { s.footHandBack(id, handBackDone) })
			return
		}
		if det.Handoff == nil && s.member == nil {
			label := "Ask " + det.Agent + " to read"
			if narrow {
				label = "Ask to read"
			}
			footKey(c, k, p, "artifact-ask-"+id, label, "Ask "+det.Agent+" to read", det.Agent+" reads your feedback when you ask; comments alone never start it", keyH, true, func() { s.deskAskRead(card, det.Agent) })
		}
	}
	say := func(lines int) {
		if words == "" {
			ui.Box(c).Grow(1).MinWidth(0)
			return
		}
		weight := 600
		if ask == nil {
			weight = 400
		}
		ui.Text(c, words).Font(Sans).FontSize(12.5).FontWeight(weight).TextColor(p.ink).MaxLines(lines).Grow(1).Shrink(1).MinWidth(0)
	}

	stacked := narrow || ask != nil && wordsWidth(c, words, Sans, 12.5, 600) > w-s.footKeysWidth(c, card, det, ask)
	if !stacked {
		bar := ui.Row(c.Key("artifact-foot-"+id)).Absolute().Left(0).Top(h-footRowH).Size(w, footRowH).Padding(0, 10, 0, 14).Gap(8).
			AlignItems(ui.Center).Background(p.bg).Label(words)
		if ask == nil {
			bar = bar.BorderWidth(1, 0, 0, 0).BorderColor(k.Hair)
		}
		bar.Children(func() {
			say(1)
			version()
			line()
			feedback()
			decline()
			main()
		})
		return footRowH
	}
	tall, wordsH, wordLines := float32(footRowH), float32(0), 1
	if ask != nil {
		room := w - 8 - 12 - wordsWidth(c, "Decline", Sans, 12, 600) - 22 - 8
		if _, n := s.handoffAt(id); n > 1 {
			room -= 2*stepD + 50
		}
		_, textH := c.MeasureText(max(80, room), ui.Span{Text: words, Font: Sans, Size: 12.5, Weight: 600})
		wordLines = max(2, min(5, int(textH/14)))
		wordsH = max(footWordsH, min(textH, 5*17)+10)
		tall += wordsH
	}
	col := ui.Column(c.Key("artifact-foot-"+id)).Absolute().Left(0).Top(h-tall).Size(w, tall).Background(p.bg).Label(words)
	if ask == nil {
		col = col.BorderWidth(1, 0, 0, 0).BorderColor(k.Hair)
	}
	col.Children(func() {
		if ask != nil {
			ui.Row(c).Size(w, wordsH).Padding(4, 8, 0, 12).Gap(4).AlignItems(ui.Center).Children(func() {
				say(wordLines)
				line()
				decline()
			})
		}
		ui.Row(c).Size(w, footRowH).Padding(0, 8).Gap(6).AlignItems(ui.Center).Children(func() {
			version()
			ui.Box(c).Grow(1).MinWidth(0)
			feedback()
			main()
		})
	})
	return tall
}

// footKeysWidth is the room a wide bar's keys take beside the words, their gaps and insets with it.
func (s *Store) footKeysWidth(c *ui.Context, card Card, det *deskDetail, ask *handoff) float32 {
	key := func(label string) float32 { return wordsWidth(c, label, Sans, 12, 600) + 22 + 8 }
	taken := float32(14 + 10 + 8)
	if at, n := s.handoffAt(card.ID); at >= 0 && n > 1 {
		taken += 2*(24+8) + wordsWidth(c, "00 / 00", Mono, 11.5, 600) + 8
	}
	if ask != nil {
		back := "Done, hand back"
		if card.Artifact != nil {
			back = "Hand back to read"
		}
		taken += key("Decline") + key(back)
	}
	if det == nil {
		return taken
	}
	said := "v" + strconv.Itoa(card.Artifact.Version) + " of " + strconv.Itoa(det.Head)
	if card.Artifact.Version < det.Head {
		said += " · older, read only"
	}
	taken += 2*(24+8) + wordsWidth(c, said, Mono, 11.5, 600) + 8 + wordsWidth(c, "00 open", Sans, 11.5, 400) + 8
	taken += key("Comment")
	if s.pageMarks(card) && !s.artDesk.marking[card.ID] {
		taken += key("Mark")
	}
	label := "Feedback"
	if s.artDesk.open[card.ID] {
		label = "Hide feedback"
	}
	return taken + key(label)
}
