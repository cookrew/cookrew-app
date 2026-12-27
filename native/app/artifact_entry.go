package app

import (
	"strconv"

	"github.com/egoist/mygo/ui"
)

// AN ARTIFACT IS ONE PRESS AWAY ON THE CHAT PAGE (owner 12-24, design docs/artifact-open-design-2026-12-24).
//
// Under the turn that made it, a page is a card: its picture, its name, what it is and one key,
// the whole card pressable. A page that needs the person wears the look's ring and says so.
// And whatever the feed has scrolled to, the cards that need the person stand in one line
// over the prompt box: the one that waited longest, the count of the rest, one press to open.

const (
	artCardMaxW   = 280
	artCardThumbH = 104
	artCardMetaH  = 44
	needStripH    = 36
)

// chatArtifactLead is the attachment shown as a card: the first page that needs the person,
// else the first page; -1 when the turn holds notes only (they stay chips).
func (s *Store) chatArtifactLead(items []FleetAttachment) int {
	lead := -1
	for i, t := range items {
		if t.Kind != "browser" {
			continue
		}
		if s.handoffOf(t.ID) != nil {
			return i
		}
		if lead < 0 {
			lead = i
		}
	}
	return lead
}

// openArtifactHere opens an attachment from the chat page: a handed-over card in its workspace, any other in full.
func (s *Store) openArtifactHere(id string) {
	if h := s.handoffOf(id); h != nil {
		s.openHandoff(*h)
		return
	}
	s.openItem(id)
}

// chatArtifactCard is a page under its agent's turn, w across at most.
func (s *Store) chatArtifactCard(c *ui.Context, k Ink, t FleetAttachment, w float32) {
	cw := min(w, artCardMaxW)
	ask := s.handoffOf(t.ID)
	ring, ringW := k.Hair2, float32(1)
	if ask != nil {
		ring, ringW = k.Ink, 2
	}
	sub := "page"
	if t.Host != nil && *t.Host != "" {
		sub = *t.Host
	}
	key, say := "Open", "Open artifact: "+t.Title
	if ask != nil {
		sub = "needs you · " + ask.Reason
		key, say = "Your turn", say+", needs you, "+ask.Reason
	}
	tapFeel(ui.Column(c.Key("chat-artifact-"+t.ID)).Width(cw).Radius(k.R(14)).Background(k.Card).Clip().
		Shadow(0, 3, 10, 0, k.shadow(k.ShadowSm)).Label(say).OnClick(func() { s.openArtifactHere(t.ID) }), k.Ink, k.R(14)).Children(func() {
		// The picture's place only draws, as all the card holds (hit_slop.go · slopFace): a
		// finger at the card's top is on the card, not aimed at the key over it.
		slopFace(ui.Box(c).Width(cw).Height(artCardThumbH).Background(k.Paper2)).Children(func() {
			if img := s.browserStill(t.ID); img != nil {
				ui.Image(c, img).Width(cw).Height(artCardThumbH).Fit(ui.Cover)
				return
			}
			// No picture yet: the page's tint over two rules, as the artifacts' cards stand in (p4_item_card.go).
			ui.Column(c).Width(cw).Padding(14, 16).Gap(8).Children(func() {
				ui.Box(c).FillWidth().Height(26).Radius(k.R(3)).Background(k.tintFill(t.ID)).Opacity(0.85)
				ui.Box(c).FillWidth().Height(6).Radius(k.R(3)).Background(k.Hair2)
				ui.Box(c).WidthPercent(70).Height(6).Radius(k.R(3)).Background(k.Hair2)
			})
		})
		ui.Row(c).Width(cw).MinHeight(artCardMetaH).Padding(4, 9).Gap(8).AlignItems(ui.Center).IgnoreInput(true).Children(func() {
			s.coin(c, k, t, 20)
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(1).Children(func() {
				ui.Text(c, t.Title).Font(k.face()).FontSize(12.5).FontWeight(700).TextColor(k.Ink).SingleLine()
				line := ui.Text(c, sub).Font(k.metaFace()).FontSize(10.5).TextColor(k.Muted)
				if ask != nil {
					line.LineHeight(1.25).MaxLines(3) // what is asked of the person is read here, not guessed
				} else {
					line.SingleLine()
				}
			})
			bg, fg := k.Paper2, k.Ink
			if ask != nil {
				bg, fg = k.Gold, k.OnGold
			}
			ui.Row(c).Height(26).Padding(0, 11).Radius(k.R(13)).Shrink(0).AlignItems(ui.Center).Background(bg).Children(func() {
				ui.Text(c, key).Font(Sans).FontSize(11.5).FontWeight(700).TextColor(fg).NoWrap()
			})
		})
		// The ring over the picture's edge too: it is the card's, not the words'.
		ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Radius(k.R(14)).InsetShadow(0, 0, 0, ringW, ring).IgnoreInput(true)
	})
}

// needStripShown says whether the line of cards that need the person stands over the box.
func (s *Store) needStripShown() bool {
	if len(s.handoffs) == 0 || !s.oneBarOn() || s.pr.trayUp || s.pr.who || s.p6.pending != "" {
		return false
	}
	// The card in full says it itself, at its foot (artifact_foot.go).
	return s.item == "" || s.handoffOf(s.item) == nil
}

// needStrip is that line, w across: the card that waited longest, how many more wait, and Open.
// On a phone it reaches over the pill at the box's left too (lead), as the forward bar does.
func (s *Store) needStrip(c *ui.Context, k Ink, w, lead float32) {
	w += lead
	h := s.handoffs[0]
	words := h.AgentName + " needs you · " + h.Reason
	more := len(s.handoffs) - 1
	say := words + ". Open " + h.CardName
	// The whole of what is asked, on as many lines as it takes (three at most).
	room := w - 12 - 5 - 7 - 7 - 7 - 56
	if more > 0 {
		room -= 80
	}
	_, wordsH := c.MeasureText(max(60, room), ui.Span{Text: words, Font: Sans, Size: 12.5, Weight: 600})
	tall := max(needStripH, min(wordsH, 3*17)+14)
	s.needTall = tall
	tapFeel(ui.Row(c.Key("need-strip")).Width(w).Translate(-lead, 0).Height(tall).Padding(0, 5, 0, 12).Gap(7).AlignItems(ui.Center).Radius(k.R(needStripH/2)).
		Background(k.WaitFill).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).Label(say).OnClick(func() { s.openHandoff(h) }), k.OnWait, k.R(needStripH/2)).Children(func() {
		ui.Box(c).Size(7, 7).Radius(k.R(3.5)).Background(k.OnWait).Shrink(0).IgnoreInput(true)
		ui.Text(c, words).Font(Sans).FontSize(12.5).FontWeight(600).TextColor(k.OnWait).MaxLines(3).Grow(1).Shrink(1).MinWidth(0).IgnoreInput(true)
		if more > 0 {
			label := strconv.Itoa(more) + " more"
			tapFeel(ui.Row(c.Key("need-strip-more")).Height(26).Padding(0, 10).Radius(k.R(13)).Shrink(0).AlignItems(ui.Center).
				InsetShadow(0, 0, 0, 1, k.OnWait.Alpha(0.55)).Label(label+" need you").Tooltip("Everything that needs you").
				OnClick(func() { s.p6.pending = "artifacts" }), k.OnWait, k.R(13)).Children(func() {
				ui.Text(c, label).Font(Sans).FontSize(11.5).FontWeight(600).TextColor(k.OnWait).NoWrap()
			})
		}
		ui.Row(c).Height(26).Padding(0, 11).Radius(k.R(13)).Shrink(0).AlignItems(ui.Center).Background(k.OnWait).IgnoreInput(true).Children(func() {
			ui.Text(c, "Open").Font(Sans).FontSize(11.5).FontWeight(700).TextColor(k.WaitFill).NoWrap()
		})
	})
}
