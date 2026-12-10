package app

import (
	"fmt"
	"math"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE PINNED ARTIFACTS PANEL, AS THE DESIGN DRAWS IT (outputs/agents-pip-demo-real) (owner 12-09: 「看起来没有那么
// 协调，别在原版基础上改了。重构吧」). A separate rendering for the Agents view's rail:
// it does not reuse the old grid's control chrome (its expand/pin/grip cells and
// edit hints, which crowded the design). A floating, rounded, a little
// see-through panel; a head naming it; its artifacts one under another, each a
// clean preview at the artifact thumbnail's proportion; a slim foot; and the
// artifacts agents are operating rising in its bottom-right corner (rail_pip.go).

const (
	railDesignMargin = 8.0
	// railDesignTop is the panel's (and its folded tab's) top in the stage: under the view's
	// tools at the top right (3 · 4 · 5), never over them.
	railDesignTop = 46.0
	// The design's top bar (agents-pip-demo · .rh): its own strip, mono caps, a hairline under it.
	railDesignHeadH = 30.0
	// The hover controls' column at an artifact's left (the design's ⤢ / pin / grip).
	railDesignCtlW = 26.0
)

// railDesignOverlay draws the design's panel OVER the Agents view (owner 12-09:
// 「重构直接做到agents view图层之上，不再占据右侧边栏」): the crew keeps the whole
// width, and the pinned artifacts float on the right, above it.
func (s *Store) railDesignOverlay(c *ui.Context, k Ink, w, h float64) {
	cards := s.railCards()
	if len(cards) == 0 {
		return
	}
	// ON A PHONE IT IS A SHEET, CLOSED UNTIL ASKED FOR (owner 12-10, S24: 「手机版pinned artifact
	// 处理不掉」: open by default it covered the crew, and its fold was an 18 px dim »). The tab
	// opens it; its × , a press beside it and the system's Back close it. Not remembered.
	phone := p6Narrow(w)
	if s.agentsChatOn() && !s.chatPinnedOpen(phone) {
		return // the feed head's « Pinned Artifacts opens it (agents_chat.go)
	}
	if phone && s.rail.sheet != s.railWorkspace() {
		s.railDesignTab(c, k, w, len(cards))
		return
	}
	if !phone && s.railPrefOf(s.railWorkspace()).Folded {
		// Folded, it leaves its tab at the right edge: the way back (owner 12-09:
		// 「>>缩回去之后就没地方再打开PINNED Artifacts了」).
		s.railDesignTab(c, k, w, len(cards))
		return
	}
	pw := 302.0 // the design's 25.6% of a 1180 view
	if pref := s.railPrefOf(s.railWorkspace()).Width; pref > 0 {
		pw = pref
	}
	if pw > w-2*railDesignMargin {
		pw = w - 2*railDesignMargin
	}
	x := w - pw - railDesignMargin
	y := railDesignTop
	ph := h - y - railDesignMargin
	if phone {
		ui.Box(c.Key("pinned-scrim")).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).ZIndex(49).
			Background(withAlpha(k.Ink, 0.12)).Label("Close the pinned artifacts").OnClick(func() { s.rail.sheet = "" })
	} else {
		steadyGap(c)
	}
	s.railDesignPanel(c, k, x, y, pw, ph)
	if phone {
		steadyGap(c)
		return
	}
	s.railDesignResize(c, k, x, y, ph, pw)
}

// railDesignPanel draws the floating panel at x,y, pw×ph: every part placed, nothing
// left to flow, so the top bar is never under the artifacts.
func (s *Store) railDesignPanel(c *ui.Context, k Ink, x, y, pw, ph float64) {
	cards := s.railCards()
	if len(cards) == 0 {
		return
	}
	W, H := float32(pw), float32(ph)
	bodyH := H - railDesignHeadH
	ui.Box(c.Key("pinned-panel")).Absolute().Left(float32(x)).Top(float32(y)).Size(W, H).
		Background(withAlpha(k.Card, 0.86)).Border(1, k.Hair2).Radius(k.R(10)).
		Shadow(0, 14, 40, 0, k.shadow(k.Shadow)).ZIndex(50).Clip().Children(func() {
		front := railFrontID(cards, s.deep.arts.railFront)
		s.railDesignCells(c, k, cards, front, W, bodyH)
		At(s.railDesignHead(c, k, W), 0, 0)
		// The artifacts agents are operating, in this panel's bottom right (rail_pip.go).
		At(ui.Box(c).Size(W, bodyH).PassThrough().Children(func() {
			s.railPipView(c, k, railBox{geo: deskRail, x: x, y: y + railDesignHeadH, w: pw, h: float64(bodyH)}, W, bodyH)
		}), 0, railDesignHeadH)
	})
}

// railDesignTab is the folded panel: a small tab at the stage's right edge, the
// pin and how many are pinned; a press opens the panel again.
func (s *Store) railDesignTab(c *ui.Context, k Ink, w float64, n int) {
	const tw, th = 64.0, 28.0
	ui.Row(c.Key("pinned-tab")).Absolute().Left(float32(w-tw-railDesignMargin)).Top(float32(railDesignTop)).Size(tw, th).
		Padding(0, 9, 0, 9).Gap(6).AlignItems(ui.Center).Justify(ui.Center).
		Background(withAlpha(k.Card, 0.92)).Border(1, k.Hair2).Radius(k.R(8)).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).
		ZIndex(50).Focusable().Label("Open the pinned artifacts").Tooltip("Pinned artifacts").
		OnClick(func() {
			if p6Narrow(w) {
				s.rail.sheet = s.railWorkspace()
				return
			}
			s.foldRail(false)
		}).Children(func() {
		ui.Text(c, "«").Font(Mono).FontSize(11).TextColor(k.InkSoft).PassThrough()
		pinGlyph(c, k, k.Seal, 12, true).PassThrough()
		ui.Text(c, itoa(n)).Font(Mono).FontSize(10).FontWeight(700).TextColor(k.InkSoft).PassThrough()
	})
}

// railDesignHead is the design's TOP BAR: PINNED ARTIFACTS in mono caps on its own
// strip, a hairline under it; the fold sits quietly at its right.
func (s *Store) railDesignHead(c *ui.Context, k Ink, w float32) ui.Element {
	head := ui.Row(c).Size(w, railDesignHeadH).Padding(0, 6, 0, 10).Gap(6).AlignItems(ui.Center).
		Background(withAlpha(k.Card, 0.94)).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2).Children(func() {
		ui.Text(c, "PINNED ARTIFACTS").Font(Mono).FontSize(8).FontWeight(700).LetterSpacing(.8).TextColor(k.Muted).NoWrap().Grow(1).Basis(0)
		// With the coboard as the default, the other pins wait behind +N (and come back on − ).
		if s.agentsChatOn() && s.roomCoboard() != nil {
			if n := s.otherPins(); n > 0 {
				word, label := fmt.Sprintf("+%d", n), fmt.Sprintf("Show %d other pinned", n)
				if s.rail.allPins {
					word, label = "−", "Only the coboard"
				}
				ui.Box(c).Height(18).Padding(0, 6).Radius(k.R(4)).Background(k.Paper2).Focusable().AlignItems(ui.Center).
					Label(label).Tooltip(label).OnClick(func() { s.rail.allPins = !s.rail.allPins }).Children(func() {
					ui.Text(c, word).Font(Mono).FontSize(9.5).TextColor(k.InkSoft).PassThrough()
				})
			}
		}
		if s.rail.sheet != "" && s.rail.sheet == s.railWorkspace() {
			// A phone's sheet: a finger-sized ×, plainly there.
			ui.Box(c).Size(28, 28).Radius(k.R(14)).Border(1, k.Hair2).Background(k.Card).Focusable().AlignItems(ui.Center).Justify(ui.Center).
				Label("Close the pinned artifacts").OnClick(func() { s.rail.sheet = "" }).Children(func() {
				ui.Text(c, "×").Font(Mono).FontSize(15).TextColor(k.Ink).PassThrough()
			})
			return
		}
		ui.Box(c).Size(18, 18).Radius(k.R(4)).Focusable().AlignItems(ui.Center).Justify(ui.Center).Label("Fold the pinned rail").
			Tooltip("Fold it away").OnClick(func() { s.foldRail(true) }).Children(func() {
			ui.Text(c, "»").Font(Mono).FontSize(11).TextColor(k.Dim).PassThrough()
		})
	})
	// The tour's pinned step rings the panel's head: the one place its name appears (owner 12-10).
	s.chatTourMark("pinned", head)
	return head
}

// railDesignCells lays the artifacts one under another across the panel's whole
// width, a hairline under each: one fills the panel (owner 12-09), more keep the
// thumbnail's 300:220 or share the height.
func (s *Store) railDesignCells(c *ui.Context, k Ink, cards []*Card, front string, w, h float32) {
	n := len(cards)
	ch := w * 220 / 300
	if n == 1 {
		ch = h
	} else if fit := h / float32(n); ch > fit {
		ch = fit
	}
	if ch < 60 {
		ch = 60
	}
	_, things, _ := s.itemDeck()
	for i, card := range cards {
		t, ok := things[card.ID]
		if !ok {
			t = thing{FleetAttachment: FleetAttachment{ID: card.ID, Kind: card.Kind, Title: card.Name}}
		}
		At(ui.Box(c.Key("pinned-cell-"+card.ID)).Size(w, ch).Children(func() {
			s.railDesignCell(c, k, card, t, card.ID == front, i, n, w, ch)
		}), 0, float64(railDesignHeadH+float32(i)*ch))
	}
}

// railDesignCell is one artifact: its LIVE picture filling the cell (the keyframe
// taken while an agent operates it, the front page's cast, or its page's look),
// square inside, and the three controls only while the pointer is on it.
func (s *Store) railDesignCell(c *ui.Context, k Ink, card *Card, t thing, front bool, index, n int, w, h float32) {
	title := t.Title
	body := ui.Box(c).Size(w, h).Background(k.Paper).Clip().Focusable().Label("Open " + title).
		OnClick(func() { s.openItem(card.ID) })
	body.Children(func() {
		s.railDesignFill(c, k, card, t, front, w, h)
		ui.Box(c).Absolute().Left(0).Bottom(0).Size(w, 1).Background(k.Hair2).PassThrough()
		if body.Hovered() || s.railPip.dragCard == card.ID {
			s.railDesignControls(c, k, card, title, index, n, h)
		}
	})
}

// railDesignFill is an artifact's picture at w×h: its keyframe, else the live front
// page, else its page's look (a note's too) — never the raw text of a note.
func (s *Store) railDesignFill(c *ui.Context, k Ink, card *Card, t thing, front bool, w, h float32) {
	// HIGH FIDELITY FIRST (owner 12-07 「desktop始终使用webview渲染，不走回退」, 12-09 「为何视图
	// 不是高保真」): a pinned browser is its own web view, square, the agents' cursors over it.
	if card.Kind == "browser" && s.railDesignLive(c, k, card, w, h) {
		return
	}
	if card.Kind == "note" {
		// The note as the app draws it, markdown and all.
		s.noteBodyIn(c, k, t, card, w, h, false)
		return
	}
	if front && card.Kind == "browser" {
		v := s.castFor(card.ID, activeBrowserTab(*card).ID)
		v.viewWith(c, k, t.Title+"'s page", w, h, func() {})
		return
	}
	if img := s.railPip.frames[card.ID]; img != nil {
		ui.Image(c, img).Size(w, h).Fit(ui.Cover)
		return
	}
	railDesignFace(c, k, t, card, w, h)
}

// railDesignLive draws a pinned browser in its own web view, square (railNative's,
// without the rounding): false where this device has none for its page.
func (s *Store) railDesignLive(c *ui.Context, k Ink, card *Card, w, h float32) bool {
	cookies, ok := s.src.(source.CardCookies)
	if s.Native == nil || !ok {
		return false
	}
	tab := activeBrowserTab(*card)
	if !s.nativeShows(tab.URL) {
		return false
	}
	id := card.ID
	return s.Native.Show(c, s.nativeCardOf(id, tab, cookies), w, h, 0, s.nativeHeld, func() { s.drawNativeCursors(c, id, w, h) })
}

// railDesignStill is the picture an operating picture shows: the web view's
// still taken at the agent's command, else the cast's frame, nil for none.
func (s *Store) railDesignStill(card string) ui.ImageSource {
	if st, ok := s.Native.(NativeStills); ok && st != nil {
		if img := st.Still(card); img != nil {
			return img
		}
	}
	return s.railPip.frames[card]
}

// railDesignFace is the design's page look, filling the box: the host strip with
// its tinted initial, the tinted band, two grey lines (p2BigThumb's, square).
func railDesignFace(c *ui.Context, k Ink, t thing, card *Card, w, h float32) {
	tint := k.tintFill(t.ID)
	head, line := t.Title, ""
	if card.Kind == "note" {
		line = p2FirstNoteLine(card.Content)
	} else if t.Host != nil && *t.Host != "" {
		head = *t.Host
	} else if u := activeBrowserTab(*card).URL; u != "" {
		head = shortHost(u)
	}
	stripH := float32(math.Max(18, math.Min(26, float64(h)*0.12)))
	ui.Column(c).Size(w, h).Background(k.Paper).Clip().Children(func() {
		ui.Row(c).Height(stripH).Padding(0, 8, 0, 8).Gap(6).AlignItems(ui.Center).Background(k.Paper2).
			BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
			ui.Box(c).Size(13, 13).Radius(k.R(6.5)).Background(tint).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, itemInitial(t.Title)).Font(Mono).FontSize(7).FontWeight(600).LineHeight(1).TextColor(k.onTint(t.ID))
			})
			ui.Text(c, head).Font(Mono).FontSize(9.5).LineHeight(1).TextColor(k.InkSoft).SingleLine().Grow(1).Basis(0)
		})
		ui.Column(c).Padding(h*0.08, w*0.06).Gap(h * 0.05).Children(func() {
			ui.Box(c).Height(h * 0.16).FillWidth().Background(tint).Opacity(0.85)
			if line != "" {
				ui.Text(c, line).Font(Mono).FontSize(8.5).TextColor(k.InkSoft).SingleLine()
			}
			ui.Box(c).Height(4).FillWidth().Background(k.Hair2)
			ui.Box(c).Height(4).WidthPercent(62).Background(k.Hair2)
		})
	})
}

// railDesignControls is the design's left column — ⤢, the pin, the grip — over the
// artifact while the pointer is on it; the grip drags it to another slot.
func (s *Store) railDesignControls(c *ui.Context, k Ink, card *Card, title string, index, n int, cellH float32) {
	ui.Column(c).Absolute().Left(4).Top(6).Width(railDesignCtlW-6).Padding(4, 0).Gap(8).AlignItems(ui.Center).
		Radius(k.R(6)).Background(withAlpha(k.Card, 0.92)).Border(1, k.Hair2).Children(func() {
		open := ui.Box(c).Size(16, 16).Focusable().Label("Expand " + title).Tooltip("Open it full").OnClick(func() { s.openItem(card.ID) })
		open.Draw(func(pt *ui.Painter, r ui.Rect) {
			x0, y0, x1, y1 := r.X+4, r.Y+r.H-4, r.X+r.W-4, r.Y+4
			pt.StrokePath(new(ui.Path).MoveTo(x0, y0).LineTo(x1, y1), 1.2, k.InkSoft)
			pt.StrokePath(new(ui.Path).MoveTo(x1-4, y1).LineTo(x1, y1).LineTo(x1, y1+4), 1.2, k.InkSoft)
			pt.StrokePath(new(ui.Path).MoveTo(x0, y0-4).LineTo(x0, y0).LineTo(x0+4, y0), 1.2, k.InkSoft)
		})
		s.pinButton(c, k, "rail-pin-"+card.ID, card.ID, title).Size(16, 16)
		grip := ui.Box(c).Size(16, 16).Focusable().Label("Move " + title).Tooltip("Drag to reorder")
		grip.Draw(func(pt *ui.Painter, r ui.Rect) {
			for row := 0; row < 3; row++ {
				for col := 0; col < 2; col++ {
					pt.Fill(ui.Rect{X: r.X + 5 + float32(col)*4, Y: r.Y + 3 + float32(row)*4, W: 2, H: 2}, k.Muted, 0)
				}
			}
		})
		_, dy, held := grip.Dragged()
		st := &s.railPip
		switch {
		case held && st.dragCard == "":
			st.dragCard, st.dragFrom, st.dragDy = card.ID, index, 0
		case held && st.dragCard == card.ID:
			st.dragDy = dy
		case !held && st.dragCard == card.ID:
			s.railDesignDrop(st, n, cellH)
		}
	})
}

// railDesignDrop puts the dragged card where the pointer let go: cells are one
// column, so the slot is its own plus the rows it moved, and the order it leaves
// is kept for this workspace.
func (s *Store) railDesignDrop(st *railPipState, n int, cellH float32) {
	from, card := st.dragFrom, st.dragCard
	st.dragCard, st.dragDy = "", 0
	cards := s.railCards()
	if card == "" || len(cards) != n || n < 2 {
		return
	}
	step := cellH
	to := from + int(math.Round(float64(st.dragDy/step)))
	if to < 0 {
		to = 0
	}
	if to > n-1 {
		to = n - 1
	}
	if to == from {
		return
	}
	ids := make([]string, 0, n)
	for _, c := range cards {
		ids = append(ids, c.ID)
	}
	moved := ids[from]
	ids = append(ids[:from], ids[from+1:]...)
	ids = append(ids[:to], append([]string{moved}, ids[to:]...)...)
	p := s.railPrefOf(s.railWorkspace())
	p.Order = ids
	s.setRailPref(s.railWorkspace(), p)
}

// railDesignResize is the panel's edge: a drag changes its width, kept for this workspace.
func (s *Store) railDesignResize(c *ui.Context, k Ink, x, y, h, w float64) {
	grip := ui.Box(c).Absolute().Left(float32(x-3)).Top(float32(y)).Size(6, float32(h)).Focusable().
		Label("Resize the pinned rail").Tooltip("Drag to resize")
	dx, _, held := grip.Dragged()
	if held || grip.Hovered() {
		grip.Draw(func(pt *ui.Painter, r ui.Rect) {
			pt.Fill(ui.Rect{X: r.X + 2, Y: r.Y + r.H/2 - 12, W: 2, H: 24}, k.Muted, 0)
		})
	}
	st := &s.railPip
	switch {
	case held:
		if !st.resizing {
			st.resizing, st.resizeW = true, w
		}
		nw := st.resizeW - float64(dx)
		if nw < 220 {
			nw = 220
		}
		if nw > 520 {
			nw = 520
		}
		p := s.railPrefOf(s.railWorkspace())
		p.Width = nw
		s.setRailPref(s.railWorkspace(), p)
	case st.resizing:
		st.resizing = false
	}
}

// shortHost is a page's host, for the tiny head lines.
func shortHost(raw string) string {
	if raw == "" {
		return ""
	}
	if i := strings.Index(raw, "://"); i >= 0 {
		raw = raw[i+3:]
	}
	if i := strings.IndexAny(raw, "/?#"); i >= 0 {
		raw = raw[:i]
	}
	return raw
}

// railDesignReserve is the width the open pinned panel takes at the stage's right on a desk
// (0 folded, empty or on a phone, where it is a sheet): the chat page leaves it free.
func (s *Store) railDesignReserve(w float64) float64 {
	if p6Narrow(w) || len(s.railCards()) == 0 || s.railPrefOf(s.railWorkspace()).Folded {
		return 0
	}
	pw := 302.0
	if pref := s.railPrefOf(s.railWorkspace()).Width; pref > 0 {
		pw = pref
	}
	return min(pw, w-2*railDesignMargin) + 2*railDesignMargin
}
