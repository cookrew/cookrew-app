package app

import (
	"strconv"

	"github.com/egoist/mygo/ui"
)

const phoneDeskBarH = 44

func deskPhone(c *ui.Context) bool {
	w, _ := innerSize(c)
	return phoneOS || w <= p6NarrowW
}

func (s *Store) phoneArtifactBar(c *ui.Context, k Ink, card Card, det *deskDetail, w, top float32) float32 {
	shown := card.Artifact.Version
	ui.Row(c.Key("artifact-phone-bar-"+card.ID)).Absolute().Left(0).Top(top).Size(w, phoneDeskBarH).
		Padding(0, 8).Gap(4).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
		s.phoneDeskVersion(c, k, card, "‹", "Older version", shown-1, shown <= 1)
		ui.Text(c, "v"+strconv.Itoa(shown)+" of "+strconv.Itoa(det.Head)).Font(Mono).FontSize(11).TextColor(k.Ink).NoWrap()
		s.phoneDeskVersion(c, k, card, "›", "Newer version", shown+1, shown >= det.Head)
		ui.Box(c).Grow(1).MinWidth(0)
		if !s.artDesk.open[card.ID] {
			label := "Feedback"
			if n := deskOpenOn(det, shown); n > 0 {
				label += " · " + strconv.Itoa(n)
			}
			phoneDeskKey(c, k, "artifact-feedback-"+card.ID, label, func() { s.openPhoneDesk(card.ID) })
		}
	})
	return phoneDeskBarH
}

func (s *Store) phoneDeskVersion(c *ui.Context, k Ink, card Card, glyph, label string, n int, disabled bool) {
	key := ui.Box(c.Key(label+"-"+card.ID)).Size(36, 44).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).
		KeepFocus().Label(label).Children(func() { ui.Text(c, glyph).Font(Sans).FontSize(18).TextColor(k.InkSoft) })
	tapButton(key, k.Ink, k.R(12), disabled, func() { s.deskShow(card, n) })
}

func (s *Store) openPhoneDesk(id string) {
	s.artDesk.init()
	s.artDesk.open[id] = true
	s.artDesk.quote[id] = nil
	// The sheet takes over from the page's remote keyboard. The comment field is native and
	// stays mounted as the keyboard resizes the page, independently of the cast's readiness.
	if v := s.cast; v != nil && v.id == id {
		v.kbd.open, v.kbd.auto, v.kbd.closeAt = false, false, 0
	}
}

func phoneDeskKey(c *ui.Context, k Ink, key, label string, action func()) {
	tapButton(ui.Row(c.Key(key)).Height(44).Padding(0, 10).Shrink(0).KeepFocus().AlignItems(ui.Center).
		Radius(k.R(12)).Label(label).Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.SealText).NoWrap()
	}), k.Ink, k.R(12), false, action)
}

func (s *Store) phoneDeskHead(c *ui.Context, k Ink, card Card, det *deskDetail) {
	ui.Row(c).Height(44).Shrink(0).Padding(0, 4, 0, 12).AlignItems(ui.Center).Children(func() {
		ui.Text(c, "Feedback · v"+strconv.Itoa(card.Artifact.Version)).Font(Sans).FontSize(13).FontWeight(700).
			TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
		if s.handoffOf(card.ID) == nil && det.Handoff == nil && s.member == nil {
			phoneDeskKey(c, k, "artifact-ask-"+card.ID, "Ask agent to read", func() { s.deskAskRead(card, det.Agent) })
		}
		phoneDeskKey(c, k, "artifact-hide-"+card.ID, "Close feedback", func() { s.artDesk.open[card.ID] = false })
	})
}

// artifactFeedbackRoom leaves a space for the page alongside the threads on a desk, or above
// them on a phone. Changing the page's height never changes the sheet's or composer's keys.
func (s *Store) artifactFeedbackRoom(c *ui.Context, k Ink, card Card, w, h, top float32) (float32, float32) {
	pw := s.deskPanelWidth(card, w)
	if pw == 0 {
		return w, h
	}
	room := max(0, h-top)
	if deskPhone(c) {
		ph := min(max(room*0.65, 210), room)
		s.deskPanel(c, k, card, 0, h-ph, w, ph, true)
		return w, h - ph
	}
	if pw < w {
		s.deskPanel(c, k, card, w-pw, top, pw, room, false)
		return w - pw, h
	}
	ph := deskPanelUnderH(room)
	s.deskPanel(c, k, card, 0, h-ph, w, ph, false)
	return w, h - ph
}
