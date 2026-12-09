package app

import (
	"fmt"
	"math"
	"strings"

	"github.com/egoist/mygo/ui"
)

// THE PINNED ARTIFACTS PANEL, AS THE DESIGN DRAWS IT (owner 12-09: 「看起来没有那么
// 协调，别在原版基础上改了。重构吧」). A separate rendering for the Agents view's rail:
// it does not reuse the old grid's control chrome (its expand/pin/grip cells and
// edit hints, which crowded the design). A floating, rounded, a little
// see-through panel; a head naming it; its artifacts one under another, each a
// clean preview at the artifact thumbnail's proportion; a slim foot; and the
// artifacts agents are operating rising in its bottom-right corner (rail_pip.go).

const (
	railDesignMargin = 8.0
	railDesignHeadH  = 26.0
	railDesignFootH  = 26.0
	railDesignGap    = 10.0
)

// railDesignOverlay draws the design's panel OVER the Agents view (owner 12-09:
// 「重构直接做到agents view图层之上，不再占据右侧边栏」): the crew keeps the whole
// width, and the pinned artifacts float on the right, above it.
func (s *Store) railDesignOverlay(c *ui.Context, k Ink, w, h float64) {
	if len(s.railCards()) == 0 || s.railPrefOf(s.railWorkspace()).Folded {
		return
	}
	pw := 320.0
	if pref := s.railPrefOf(s.railWorkspace()).Width; pref > 0 {
		pw = pref
	}
	if pw > w-2*railDesignMargin {
		pw = w - 2*railDesignMargin
	}
	x := w - pw - railDesignMargin
	ph := h - 2*railDesignMargin
	s.railDesignPanel(c, k, x, railDesignMargin, pw, ph)
	s.railDesignResize(c, k, x, railDesignMargin, ph, pw)
}

// railDesignPanel draws the floating panel at x,y, pw×ph.
func (s *Store) railDesignPanel(c *ui.Context, k Ink, x, y, pw, ph float64) {
	cards := s.railCards()
	if len(cards) == 0 {
		return
	}
	ui.Box(c.Key("pinned-panel")).Absolute().Left(float32(x)).Top(float32(y)).Size(float32(pw), float32(ph)).
		Background(withAlpha(k.Paper, 0.9)).Border(1, k.Hair2).Radius(k.R(12)).
		Shadow(0, 12, 32, 0, k.shadow(k.Shadow)).ZIndex(50).Clip().Children(func() {
		s.railDesignHead(c, k, float32(pw), len(cards))
		front := railFrontID(cards, s.deep.arts.railFront)
		s.railDesignCells(c, k, cards, front, float32(pw), float32(ph)-railDesignHeadH-railDesignFootH)
		s.railDesignFoot(c, k, float32(pw), len(cards))
		// The artifacts agents are operating, in this panel's bottom right.
		s.railPipView(c, k, railBox{geo: deskRail, x: x, y: y + railDesignHeadH, w: pw, h: ph - railDesignHeadH - railDesignFootH}, float32(pw), float32(ph-railDesignHeadH-railDesignFootH))
	})
}

func (s *Store) railDesignHead(c *ui.Context, k Ink, w float32, n int) {
	ui.Row(c).Height(railDesignHeadH).Padding(0, 12, 0, 12).Gap(7).AlignItems(ui.Center).Children(func() {
		pinGlyph(c, k, k.Seal, 12, true)
		ui.Text(c, "PINNED ARTIFACTS").Font(Mono).FontSize(8.5).LetterSpacing(.9).TextColor(k.InkSoft).NoWrap()
		ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(8.5).TextColor(k.Dim).Grow(1).TextAlign(ui.End).NoWrap()
	})
	ui.Box(c).Height(1).Background(k.Hair2)
}

// railDesignCells stacks the artifacts one under another, each a clean preview.
func (s *Store) railDesignCells(c *ui.Context, k Ink, cards []*Card, front string, w, h float32) {
	cw := w - 20
	// One pinned artifact fills the panel (owner 12-09); more share its height.
	ch := cw * 220 / 300
	if len(cards) == 1 {
		ch = h - 10
	} else if n := len(cards); n > 0 {
		if fit := (h - float32(n-1)*railDesignGap - 8) / float32(n); ch > fit {
			ch = fit
		}
	}
	if ch < 60 {
		ch = 60
	}
	y := float32(4)
	for i, card := range cards {
		At(ui.Box(c).Size(cw, ch).Children(func() {
			s.railDesignCell(c, k, card, card.ID == front, i, len(cards), cw, ch, ch)
		}), 10, float64(y))
		y += ch + railDesignGap
	}
}

// railDesignCell is one artifact: its name and, under it, its page or note in miniature.
func (s *Store) railDesignCell(c *ui.Context, k Ink, card *Card, front bool, index, n int, w, h, cellH float32) {
	title, host := card.Name, ""
	browser := card.Kind == "browser"
	if browser {
		tab := activeBrowserTab(*card)
		if tab.Title != "" {
			title = tab.Title
		}
		host = tab.URL
	}
	// No rounded corners inside the artifact (owner 12-09): the panel's own corners are the only ones.
	body := ui.Box(c).Size(w, h).Background(k.Card).Border(1, k.Hair2).Clip().Focusable().
		Label("Open " + title).OnClick(func() { s.openItem(card.ID) })
	body.Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm))
	body.Children(func() {
		// The head line: its kind, its name (one line), its host.
		ui.Row(c).Height(20).Padding(0, 7, 0, 7).Gap(5).AlignItems(ui.Center).Children(func() {
			kind := "note"
			if browser {
				kind = "browsers"
			}
			k.Glyph(c, kind, k.InkSoft, 9)
			ui.Text(c, title).Font(Mono).FontSize(8.5).TextColor(k.InkSoft).SingleLine().Grow(1).Basis(0)
			if host != "" {
				ui.Text(c, shortHost(host)).Font(Mono).FontSize(7.5).TextColor(k.Dim).NoWrap()
			}
		})
		// The design's three buttons, over the artifact while the pointer is on it.
		if body.Hovered() {
			ui.Row(c).Absolute().Left(4).Top(1).Gap(2).Children(func() {
				open := ui.Box(c).Size(14, 14).Focusable().Label("Expand " + title).OnClick(func() { s.openItem(card.ID) })
				open.Draw(func(pt *ui.Painter, r ui.Rect) {
					pt.StrokePath(new(ui.Path).MoveTo(r.X+3, r.Y+r.H-3).LineTo(r.X+r.W-3, r.Y+3), 1.2, k.InkSoft)
				})
				s.pinButton(c, k, "rail-pin-"+card.ID, card.ID, title).Size(14, 14)
				grip := ui.Box(c).Size(14, 14).Focusable().Label("Move " + title)
				grip.Draw(func(pt *ui.Painter, r ui.Rect) {
					for row := 0; row < 3; row++ {
						for col := 0; col < 2; col++ {
							pt.Fill(ui.Rect{X: r.X + 4 + float32(col)*3, Y: r.Y + 3 + float32(row)*3, W: 2, H: 2}, k.Dim, 0)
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
		// Its face: the page in miniature, or the note's first words.
		pw, ph := w-2, h-22
		At(ui.Box(c).Size(pw, ph).Background(k.Paper).Clip().Children(func() {
			if img := s.railPip.frames[card.ID]; img != nil {
				ui.Image(c, img).Size(pw, ph).Fit(ui.Cover)
				return
			}
			if browser && front {
				v := s.castFor(card.ID, activeBrowserTab(*card).ID)
				v.viewWith(c, k, title+"'s page", pw, ph, func() {})
				return
			}
			if browser {
				ui.Row(c).Height(12).Padding(0, 6, 0, 6).Background(k.Paper2).AlignItems(ui.Center).Children(func() {
					ui.Text(c, shortHost(host)).Font(Mono).FontSize(6.5).TextColor(k.Dim).SingleLine()
				})
				ui.Column(c).Padding(7, 7, 0, 7).Gap(4).Children(func() {
					for i := 0; i < 4; i++ {
						ui.Box(c).Size(float32(pw-14)*[]float32{.8, .58, .7, .44}[i], 3).Radius(k.R(1.5)).Background(k.Hair2)
					}
				})
				return
			}
			lines := strings.Split(strings.TrimSpace(card.Content), "\n")
			ui.Column(c).Padding(8, 8, 0, 8).Gap(3).Children(func() {
				for i, line := range lines {
					if i > 4 || strings.TrimSpace(line) == "" {
						continue
					}
					ui.Text(c, line).Font(k.face()).FontSize(8).LineHeight(1.2).TextColor(k.InkSoft).SingleLine()
				}
			})
		}), 1, 21)
	})
}

// railDesignFoot is the slim foot: the fold, and the way to the rest of the artifacts.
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
	step := cellH + railDesignGap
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
	grip.Draw(func(pt *ui.Painter, r ui.Rect) {
		pt.Fill(ui.Rect{X: r.X + 2, Y: r.Y + r.H/2 - 8, W: 2, H: 16}, k.Dim, 0)
	})
	dx, _, held := grip.Dragged()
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

func (s *Store) railDesignFoot(c *ui.Context, k Ink, w float32, n int) {
	ui.Box(c).Height(1).Background(k.Hair2)
	ui.Row(c).Height(railDesignFootH).Padding(0, 10, 0, 10).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Box(c).Size(18, 18).Radius(k.R(5)).Focusable().AlignItems(ui.Center).Justify(ui.Center).Label("Fold the pinned rail").
			Tooltip("Fold it to the edge").OnClick(func() { s.foldRail(true) }).Children(func() {
			ui.Text(c, "»").Font(Mono).FontSize(12).TextColor(k.InkSoft).PassThrough()
		})
		ui.Box(c).Grow(1).Basis(0)
		label := fmt.Sprintf("+ %d more artifacts", max(0, n-1))
		ui.Box(c).Focusable().Label(label).OnClick(func() { s.goStop(StopArtifacts) }).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(8).TextColor(k.Dim).NoWrap()
		})
	})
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
