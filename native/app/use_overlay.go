package app

import (
	"context"
	"encoding/json"
	"reflect"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// What is happening on a screen card, over its frame (use/UseOverlay.tsx):
// the device line, a stale veil, a closed window's way on, the remote bar in
// a band of its own beside the picture (remote-layout.ts), and a state that
// cannot be read standing over the frame, opaque, with its next action.
//
// The cast here does not redial (cast.go: a closed line is ended), so a line
// that ended after a picture is the renderer's "reconnecting", and after
// LINE_LOST_MS the Mac counts as gone.

type cardDesk struct {
	endedAt  float64 // when the line ended, ms (0: it has not)
	busy     bool
	err      string
	refusal  *source.RemoteState
	refActs  remoteActs
	cover    *source.RemoteState // the cover last drawn: Check again's answer holds until it changes
	fresh    *source.RemoteState
	coverAct remoteActs
	goneBusy bool
	goneErr  string
}

func (s *Store) cardDeskOf(id string) *cardDesk {
	if s.use.cards == nil {
		s.use.cards = map[string]*cardDesk{}
	}
	d := s.use.cards[id]
	if d == nil {
		d = &cardDesk{}
		s.use.cards[id] = d
	}
	return d
}

// barRowHeight is the row's height as drawn: its line, the hint's, and the
// awake line it always keeps (other viewers coming and going must not move the picture).
func barRowHeight(m barModel) float64 {
	h := float64(rowHeightGuess)
	if m.Hint != "" {
		h += 18
	}
	return h + 16
}

// barWords is what a row w wide needs past its one line so its sentences are read whole: under is
// whether the control line stands on its own lines below the acts ("Remote control is off, and
// only someone at the machine can tur…"), more the height they and a long hint add.
func barWords(c *ui.Context, ls []uline, w float32) (under bool, more float32) {
	room := w - 16
	acts, body := float32(0), ""
	for _, l := range ls {
		switch {
		case l.Role == "short":
		case l.Role == "note" && l.Act == "":
			if _, h := c.MeasureText(room, ui.Span{Text: l.Text, Font: rpFace, Size: 11.5}); h > 20 {
				more += h - 15
			}
		case l.Role == "link" && l.Act == "":
			acts += 12 + wordsWidth(c, l.Text, rpFace, 12, 500) + 10
		case l.Act == "":
			body = l.Text
		case l.Role != "link":
			acts += wordsWidth(c, l.Text, rpFace, 12, 600) + 24 + 10
		}
	}
	if body != "" && wordsWidth(c, body, rpFace, 12, 500) > room-acts {
		_, h := c.MeasureText(room, ui.Span{Text: body, Font: rpFace, Size: 12, Weight: 500})
		return true, more + h + 6
	}
	return false, more
}

// useFrame draws a card's page w×h at top, with what stands over it.
func (s *Store) useFrame(c *ui.Context, k Ink, id string, v *castView, w, h, top float32, onEnd func()) {
	st, d := v.device, s.cardDeskOf(id)
	connection := v.connection(c)
	reconnecting := connection == "reconnecting"
	ended := v.ended && v.frame != nil
	if !ended {
		d.endedAt = 0
	} else if d.endedAt == 0 {
		d.endedAt = nowMs()
	}
	lineLost := d.endedAt > 0 && nowMs()-d.endedAt >= lineLostMs
	if ended && !lineLost {
		c.Invalidate() // the cover is due at LINE_LOST_MS
	}
	var heard *float64
	if v.frameAt > 0 {
		heard = &v.frameAt
	}
	cover := coverState(st, lineLost, heard)
	// The renderer keeps Check again's answer until the card's state changes; a
	// state here is read again each frame, so the two are compared by value.
	if !sameRemote(cover, d.cover) {
		d.cover, d.fresh = cover, nil
	}
	if cover != nil && d.fresh != nil {
		cover = d.fresh
	}
	gone := goneOffered(st)
	var ctl *cardControl
	if cover == nil && !gone {
		ctl = remoteBarControl(st)
	}
	live := v.open && v.frame != nil && connection == "live"
	if !live && !reconnecting {
		connection = "stalled"
	}
	where, reach := s.useWhere(), s.useReach()
	var model barModel
	barH := -1.0
	if ctl != nil {
		model = remoteBar(ctl, where, reach, connection, nowMs())
		_, canGrant := s.src.(source.UnlockGrants)
		_, more := barWords(c, barLines(barProps{Model: model, Place: "row", Connection: connection, Error: d.err, SetUpButton: canGrant, Band: true}), w)
		barH = barRowHeight(model) + float64(more)
	}
	layout := remoteLayout(float64(w), float64(h), float64(v.frameW), float64(v.frameH), barH)
	a := layout.Area
	At(ui.Box(c).Size(float32(a.Width), float32(a.Height)).Children(func() {
		v.view(c, k, "the card's page", float32(a.Width), float32(a.Height))
	}), a.Left, float64(top)+a.Top)
	box := func(r fitRect, z int) ui.Element {
		return At(ui.Box(c).Size(float32(r.Width), float32(r.Height)).ZIndex(z), r.Left, float64(top)+r.Top)
	}
	computer := st != nil && st.Use == "computer"
	if frameIsStale(computer, v.frame != nil, live) && cover == nil {
		// .rp-stale: the whole overlay dimmed rgb(10 10 12 / .55) while the picture is old.
		box(fitRect{Width: float64(w), Height: float64(h)}, 5).Background(ui.RGBA(10, 10, 12, .55)).Label("stale picture")
	}
	text, tone := "", ""
	if cover == nil && !(ctl != nil && st.State == "live") {
		text, tone = deviceLine(st, reconnecting)
	}
	if tone != "" {
		// .use-device: a dark pill top centre, 10 down, 4/10 inside, 10 round; a warning in rust.
		bg := ui.RGBA(20, 20, 24, .72)
		if tone == "warn" {
			bg = ui.RGBA(120, 53, 15, .86)
		}
		At(ui.Row(c).Width(w).Justify(ui.Center).ZIndex(6).PassThrough().Children(func() {
			ui.Box(c).MaxWidth(w-24).Padding(4, 10).Radius(k.R(10)).Background(bg).Role(ui.RoleStatus).Label("device: " + text).Children(func() {
				ui.Text(c, text).Font(rpFace).FontSize(11).FontWeight(500).LineHeight(1.35).TextColor(rpInk).TextAlign(ui.Center).Wrap().
					// MyGo sets a line 1px lower than Chrome, and snaps the pill Chrome centres by
					// translateX(-50%) on its fractional width: the words give both back.
					MaxWidth(w-44).Margin(-1, -0.15, 1, 0.15)
			})
		}), 0, float64(top)+10)
	}
	if gone {
		s.goneOffer(c, k, id, d, w, h, top)
	}
	if ctl != nil {
		s.remoteBarView(c, k, id, d, ctl, model, layout.Band, connection, top, onEnd)
	}
	if cover != nil {
		cv := cover
		d.coverAct.state = cv
		d.coverAct.check = func() { s.checkCover(d, cv) }
		d.coverAct.opened = d.coverAct.check
		// .rp-cover: #16161a over the whole frame, the panel centred, then a plain underlined leave,
		// 14 under it (.rp-cover-body's grid gap).
		box(fitRect{Width: float64(w), Height: float64(h)}, 8).Background(ui.Hex("#16161a")).Label("remote cover").Children(func() {
			inner := min(rpContent+36, w-32)
			ui.Column(c).Width(inner).Gap(14).AlignItems(ui.Center).Attach(ui.AnchorCenter, ui.AnchorCenter).Children(func() {
				s.remotePanelView(c, k, inner, &d.coverAct, cv)
				if onEnd != nil {
					tapFeel(ui.Box(c).MinHeight(36).Padding(0, 12).AlignItems(ui.Center).Justify(ui.Center).Label("End session").OnClick(onEnd), k.Ink, 0).Children(func() {
						ui.Text(c, "End session").Font(rpFace).FontSize(13).FontWeight(500).LineHeight(1.2).TextColor(rpSoft).Underline()
					})
				}
			})
		})
	}
	if d.refusal != nil && ctl != nil {
		rf := d.refusal
		d.refActs.state = rf
		d.refActs.check = func() { s.askControl(id, d, true) }
		box(fitRect{Width: float64(w), Height: float64(h)}, 9).Background(k.Card).Label("remote refusal").Children(func() {
			ui.Column(c).Width(min(420, w-40)).Gap(10).Attach(ui.AnchorCenter, ui.AnchorCenter).Children(func() {
				s.remotePanelView(c, k, min(420, w-40), &d.refActs, rf)
				frButton(c, k, "Keep watching", false, false, func() { d.refusal = nil })
			})
		})
	}
}

// sameRemote is the renderer's identity test for a status (it holds one object; this reads each frame).
func sameRemote(a, b *source.RemoteState) bool {
	if a == nil || b == nil {
		return a == b
	}
	return reflect.DeepEqual(*a, *b)
}

// checkCover is RemoteCover's Check again: the access read again, keeping when the picture was last seen.
func (s *Store) checkCover(d *cardDesk, shown *source.RemoteState) {
	dk, ok := s.desk()
	if !ok {
		return
	}
	d.coverAct.busy = true
	s.useCall(dk.DeskAccess, func(m map[string]any, err error) {
		d.coverAct.busy = false
		st, _ := accessOf(m)
		if err != nil || st == nil {
			d.coverAct.note = "Still cannot reach it"
			return
		}
		st.LastSeenAt = shown.LastSeenAt
		d.fresh = st
	})
}

// askControl is RemoteBar's ask: take (on) or give back control of this card.
func (s *Store) askControl(card string, d *cardDesk, on bool) {
	dk, ok := s.desk()
	if !ok {
		return
	}
	d.busy, d.err = true, ""
	s.useCall(func(ctx context.Context) (json.RawMessage, error) { return dk.RemoteCardControl(ctx, card, on) }, func(m map[string]any, err error) {
		d.busy = false
		switch {
		case err != nil:
			d.err = err.Error()
		case m != nil && m["ok"] == true:
			d.refusal = nil
		default:
			d.refusal = parseRemoteState(m["state"])
			if d.refusal == nil {
				d.err = refusalOf(m)
			}
		}
	})
}

func (s *Store) remoteBarView(c *ui.Context, k Ink, card string, d *cardDesk, ctl *cardControl, m barModel, band *barBand, connection string, top float32, onEnd func()) {
	_, canGrant := s.src.(source.UnlockGrants)
	p := barProps{Model: m, Place: band.Place, Connection: connection, Error: d.err, SetUpButton: canGrant, Band: true}
	ls := barLines(p)
	act := func(id string) {
		switch id {
		case "take":
			s.askControl(card, d, true)
		case "give":
			s.askControl(card, d, false)
		case "set-up-unlock":
			s.openGrantSheet(nil)
		case "end":
			if ctl.Until != nil {
				s.askControl(card, d, false)
			}
			if onEnd != nil {
				onEnd()
			}
		}
	}
	r := band.Rect
	frame := At(ui.Box(c).Size(float32(r.Width), float32(r.Height)).ZIndex(7).Background(ui.Hex("#141418")).Label("Remote desktop"), r.Left, float64(top)+r.Top)
	if band.Place == "pill" {
		// .rp-bar.rp-bar-pill: a column 8/5 inside, 6 apart — the link's 7px dot,
		// the state in 11 #d4d4d8, then full-width buttons 36 tall at 11.5.
		link := ui.Hex("#4ade80")
		if connection != "live" {
			link = ui.Hex("#fbbf24")
		}
		frame.Children(func() {
			iw := float32(r.Width) - 10
			ui.Column(c).Fill().Padding(8, 5).Gap(6).Children(func() {
				ui.Row(c).Width(iw).Height(7).Justify(ui.Center).Children(func() {
					ui.Box(c).Size(7, 7).Radius(k.R(3.5)).Background(link).Label(connectionWords[connection])
				})
				for _, l := range ls {
					if l.Act == "" {
						col := rpSoft
						if l.Role == "error" {
							col = ui.Hex("#ffb4a2")
						}
						ui.Text(c, l.Text).Font(rpFace).FontSize(11).FontWeight(500).LineHeight(1.35).TextColor(col).Wrap().Width(iw).
							TextAlign(ui.Center).Margin(-1, 0, 1, 0).Label(m.PillSaid)
						continue
					}
					barPillButton(c, k, l, iw, d.busy, act)
				}
			})
		})
		return
	}
	under, _ := barWords(c, ls, float32(r.Width))
	said := func(l uline) ui.Element {
		col := rpInk
		if l.Role == "error" {
			col = ui.Hex("#ffb4a2")
		}
		return ui.Text(c, l.Text).Font(rpFace).FontSize(12).FontWeight(500).LineHeight(1.35).TextColor(col).Label(l.Text)
	}
	// The row (remote.css · .rp-bar.rp-bar-band): an opaque #141418 band, 6/8 inside,
	// system-ui 500 12/1.35 in #f4f4f5; the link's 7px dot, the control line taking
	// the rest, the acts 6 apart; a hint or the set-up link on a second line the band clips.
	frame.Clip().Children(func() {
		ui.Column(c).Fill().Padding(6, 8).Gap(2).Children(func() {
			ui.Row(c).FillWidth().Height(32).Gap(10).AlignItems(ui.Center).Children(func() {
				for _, l := range ls {
					switch {
					case l.Role == "short" || (l.Role == "note" && l.Act == ""):
					case l.Role == "link" && l.Act == "":
						link := ui.Hex("#4ade80")
						if connection != "live" {
							link = ui.Hex("#fbbf24")
						}
						ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
							ui.Box(c).Size(7, 7).Radius(k.R(3.5)).Background(link)
							ui.Text(c, l.Text).Font(rpFace).FontSize(12).FontWeight(500).LineHeight(1.35).TextColor(rpInk).NoWrap().Margin(-1, 0, 1, 0)
						})
					case l.Act == "" && under:
						ui.Box(c).Grow(1).MinWidth(0) // it stands under the acts
					case l.Act == "":
						said(l).SingleLine().Grow(1).MinWidth(0).Margin(-1, 0, 1, 0)
					case l.Role != "link":
						barButton(c, k, l, d.busy, act)
					}
				}
			})
			for _, l := range ls {
				if under && l.Act == "" && (l.Role == "body" || l.Role == "error") {
					said(l).Width(float32(r.Width) - 16)
				}
				if l.Role == "note" {
					ui.Text(c, l.Text).Font(rpFace).FontSize(11.5).TextColor(rpSoft).Width(float32(r.Width) - 16)
				}
				if l.Role == "link" && l.Act != "" {
					tapFeel(ui.Text(c, l.Text).Font(rpFace).FontSize(11.5).TextColor(rpSoft).Underline().Label("Set up unlock").OnClick(func() { act(l.Act) }), k.Ink, 0)
				}
			}
		})
	})
}

var barLabels = map[string]string{"take": "Take control", "give": "Give back", "end": "End session", "set-up-unlock": "Set up unlock"}

// barButton is .rp-bar-btn: 32 tall, 5/11, a white 0.32 ring, 8 round, 600 12/1.2;
// Take control (the primary) in the seal with white words.
func barButton(c *ui.Context, k Ink, l uline, busy bool, act func(string)) {
	bg, fg, ring := ui.Transparent, rpInk, rpLine
	if l.Role == "primary" {
		bg, fg, ring = rpSeal, ui.RGB(255, 255, 255), ui.Transparent
	}
	b := ui.Box(c).MinHeight(32).Padding(0, 11).Radius(k.R(8)).Background(bg).Border(1, ring).AlignItems(ui.Center).Justify(ui.Center).
		Key("rp-bar-" + l.Act).Label(barLabels[l.Act])
	if busy && (l.Act == "take" || l.Act == "give") {
		b.Opacity(.5)
	} else {
		id := l.Act
		tapFeel(b.OnClick(func() { act(id) }), k.Ink, k.R(8))
	}
	b.Children(func() {
		ui.Text(c, l.Text).Font(rpFace).FontSize(12).FontWeight(600).LineHeight(1.2).TextColor(fg).NoWrap().Margin(-1, 0, 1, 0)
	})
}

// barPillButton is .rp-bar-pill .rp-bar-btn: the band's width, 36 tall, 4/2, 600 11.5.
func barPillButton(c *ui.Context, k Ink, l uline, w float32, busy bool, act func(string)) {
	bg, fg, ring := ui.Transparent, rpInk, rpLine
	if l.Role == "primary" {
		bg, fg, ring = rpSeal, ui.RGB(255, 255, 255), ui.Transparent
	}
	b := ui.Box(c).Width(w).MinHeight(36).Padding(0, 2).Radius(k.R(8)).Background(bg).Border(1, ring).AlignItems(ui.Center).Justify(ui.Center).
		Key("rp-bar-" + l.Act).Label(barLabels[l.Act])
	if busy && (l.Act == "take" || l.Act == "give") {
		b.Opacity(.5)
	} else {
		id := l.Act
		tapFeel(b.OnClick(func() { act(id) }), k.Ink, k.R(8))
	}
	b.Children(func() {
		ui.Text(c, l.Text).Font(rpFace).FontSize(11.5).FontWeight(600).LineHeight(1.2).TextColor(fg).NoWrap().Margin(-1, 0, 1, 0)
	})
}

// goneOffer is GoneOffer: the whole screen, or another window, on this same card.
// .use-offer: min(420, 100% - 24) wide, centred in the frame, its buttons wrapping 8 apart.
func (s *Store) goneOffer(c *ui.Context, k Ink, card string, d *cardDesk, w, h, top float32) {
	ls := goneLines(d.goneErr)
	ow := min(420, w-24)
	At(ui.Box(c).Size(w, h).ZIndex(7).PassThrough().Children(func() {
		ui.Row(c).Width(ow).Wrap().Gap(8).Justify(ui.Center).Attach(ui.AnchorCenter, ui.AnchorCenter).Label("This card's window has closed").Children(func() {
			for _, l := range ls {
				if l.Role != "button" {
					continue
				}
				id := l.Act
				b := tapFeel(ui.Box(c).MinHeight(36).Padding(0, 13).Radius(k.R(9)).Background(ui.RGBA(20, 20, 24, .82)).Border(1, rpLine).
					AlignItems(ui.Center).Justify(ui.Center).Label(l.Text).Disabled(d.goneBusy).DimDisabled(false).OnClick(func() {
					if id == "pick-another" {
						s.openSourcePicker(card, false)
						return
					}
					s.showTheScreen(card, d)
				}), k.Ink, k.R(9))
				if d.goneBusy {
					b.Opacity(.6)
				}
				b.Children(func() {
					ui.Text(c, l.Text).Font(rpFace).FontSize(13).FontWeight(600).LineHeight(1.2).TextColor(rpInk).NoWrap().Margin(-1, 0, 1, 0)
				})
			}
			if d.goneErr != "" {
				// .use-offer-error: a full row, rust, 4/10, 8 round.
				ui.Box(c).Width(ow).Padding(4, 10).Radius(k.R(8)).Background(ui.RGBA(120, 53, 15, .86)).Role(ui.RoleStatus).Label("alert: " + d.goneErr).Children(func() {
					ui.Text(c, d.goneErr).Font(rpFace).FontSize(11).FontWeight(500).LineHeight(1.35).TextColor(rpInk).TextAlign(ui.Center).Wrap().Width(ow - 20)
				})
			}
		})
	}), 0, float64(top))
}

// showTheScreen is UseOverlay.tsx · showTheScreen: this card, pointed at the main display.
func (s *Store) showTheScreen(card string, d *cardDesk) {
	dk, ok := s.desk()
	if !ok {
		d.goneErr = "This client cannot show the screen"
		return
	}
	d.goneBusy, d.goneErr = true, ""
	s.useCall(func(ctx context.Context) (json.RawMessage, error) {
		return dk.OpenUseSource(ctx, map[string]any{"source": "screen:main", "card": card})
	}, func(m map[string]any, err error) {
		d.goneBusy = false
		switch {
		case err != nil:
			d.goneErr = err.Error()
		case m == nil:
			d.goneErr = "This client cannot show the screen"
		default:
			d.goneErr = refusalOf(m)
		}
	})
}
