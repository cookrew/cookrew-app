package app

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo/ui"
)

// AN ARTIFACT'S CARD (owner 12-25: the artifact's window rebuilt whole, on the parent an agent's
// card has). A browser or a note stands on the window an agent's card stands on (card_window.go):
// the same frame, the same head on the same geometry, the same toolbar at its right, the same
// pager under it. Only what it holds is its own:
//
//   - the head: its face, its name over one line (a page's address, which a press edits), and
//     the toolbar [ 📌 │ ‹ ⛶ × ] (owner 12-20: back, pin, full screen, remove, nothing else).
//     ‹ closes the card; on the pane's own pinned card it is », which hides the pane;
//   - under the head, why a pin was refused, when one was;
//   - the body: the note (read, or edited on a double click), or the page's tab strip and the
//     live page with what it asks of the person at its foot (artifact_foot.go).
//
// It is drawn by one function wherever it stands (artifactCardIn): beside the conversation on a
// desk, in the conversation's column on a narrow one, over the whole stage on a phone. Its other
// form is full screen (art_full.go). Nothing else draws an artifact's page.

// artifactCard is the artifact's kind of card (card_window.go · cardKind).
type artifactCard struct {
	cardBase
	t    thing
	card *Card // the canvas's card, nil until the canvas holds it
	// docked: it is the pane's own pinned card, not one the person opened (artifact_pane.go).
	docked bool
	// x, y is the sheet's corner in its stage: the page's copy is laid by it (p2_replica.go).
	x, y float64
}

// page is the card the head and the page work on, a bare one while the canvas has none.
func (ac artifactCard) page() Card { return itemBrowserCard(ac.t, ac.card) }

// stageItem draws the artifact the person opened over the whole stage, w by h: a phone's sheet.
func (s *Store) stageItem(c *ui.Context, k Ink, w, h float64) {
	if !s.artifactCardIn(c, k, s.item, w, h, false) {
		s.itemAbsent(c, k, s.item, w, h)
	}
}

// itemAbsent is a stage w by h whose artifact id the open workspace does not have. While a part of
// the fleet is still on its way (fleet_parts.go) the artifact can be in it: the stage says it reads,
// with the way back a card has. Otherwise it is gone: the conversation again.
func (s *Store) itemAbsent(c *ui.Context, k Ink, id string, w, h float64) {
	if !s.fleetShort() {
		if id == s.item {
			s.openItem("")
		}
		return
	}
	ui.Box(c.Key("item-reading")).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).Children(func() {
		ui.Text(c, "Reading the artifact…").Font(Mono).FontSize(12).Italic().TextColor(k.Muted).Attach(ui.AnchorCenter, ui.AnchorCenter)
	})
	if id != s.item {
		return // the pane's own pinned card: nobody opened it
	}
	if c.Shortcut(0, ui.KeyEscape) {
		s.openItem("")
	} else if s.cardGeoFor(w).phone {
		At(s.itemGrabber(c, k, w), (w-72)/2, 0)
	}
}

// artifactCardIn draws artifact id's card in a stage w by h, the deck's pager under it. It
// answers false when the open workspace has no such artifact.
func (s *Store) artifactCardIn(c *ui.Context, k Ink, id string, w, h float64, docked bool) bool {
	ids, things, _ := s.itemDeck()
	t, ok := things[id]
	if !ok {
		return false
	}
	g := s.cardGeoFor(w)
	// Under the card, the pager only: no box stands under an artifact (owner 12-17, L267).
	foot, roof := fullColFoot, 0.0
	if g.phone {
		roof = itemGrabRoom // a phone's sheet has its grabber over it (owner 12-24)
	}
	switch {
	case !s.linkedFull():
		foot = g.foot // the stage before the merged dock keeps its prompt under the sheet
	case len(ids) < 2:
		foot = g.inset // a workspace's only artifact has no pager under it
	}
	at := cardPlaceIn(w, h, g, foot, roof)
	s.cardSheet(c, k, artifactCard{cardBase{s, c, k}, t, s.itemCard(id), docked, at.x, at.y}, g, at.x, at.y, at.sw, at.sh)
	if g.phone {
		At(s.itemGrabber(c, k, w), (w-72)/2, 0)
	}
	// A phone pages with its thumb on the pips; a desk has the arrows beside them.
	s.itemPager(c, k, ids, things, id, w, at.y+at.sh+5, !g.phone)
	return true
}

func (ac artifactCard) window(sw, sh float64, g fullGeo) cardWindow {
	win := cardWindow{
		key: "item-sheet", g: g, clip: true, headBand: g.rule,
		head: func(look fullCardLook) { ac.head(look, sw, g) },
		band: func(fullCardLook) float64 { return ac.pinRefusal(sw, g) },
		body: func(_ fullCardLook, top float64) { ac.body(sw, sh, g, top) },
	}
	if ac.away() {
		win.head, win.band = nil, nil
	}
	return win
}

// away is whether the card's artifact is in full screen (art_full.go): its page stands alone
// over the window, and the card under it keeps its place with nothing on its head to press or
// to read out.
func (ac artifactCard) away() bool {
	b := &ac.s.browser
	return b.full && b.id == ac.t.ID
}

// head is the artifact's head: its face, its name over its line, and the toolbar.
func (ac artifactCard) head(look fullCardLook, sw float64, g fullGeo) {
	s, c, k, t := ac.s, ac.c, ac.k, ac.t
	At(s.itemFace(c, k, t, g.face), float64(g.faceX), float64(g.faceY))
	whoW := cardWhoWidth(g, ac.toolbar(sw, g))
	if t.Kind == "browser" {
		s.itemBrowserWho(c, k, look, g, t, ac.page(), whoW)
		return
	}
	At(ui.Column(c).Gap(g.whoGap).Children(func() {
		cardName(c, look, g, t.Title, whoW)
		cardLine(c, k, g, Caps("note"), whoW)
	}), float64(g.whoX), float64(g.whoY))
}

// toolbar draws the head's toolbar (head_bar.go) and returns its left: the pin, then the
// window's keys. ‹ closes the card for the conversation or the pane's own card; the pane's own
// card has » in its place, which hides the pane. ⛶ is the true full screen (art_full.go), and ×
// removes the artifact after the confirm (confirm.go).
func (ac artifactCard) toolbar(sw float64, g fullGeo) float64 {
	s, c, k, t := ac.s, ac.c, ac.k, ac.t
	id := t.ID
	pin := barTool{w: fullKeyD, draw: func() {
		// As large as the pill's own keys, and its press as far past it as theirs (cardKeyEl).
		s.pinButtonIn(c, k, "item-pin-"+id, id, t.Title, fullKeyD, cardKeySlop(c)).Radius(k.R(fullKeyD / 2))
	}}
	first := backKey("item-back", s.itemBackWord(), func() { s.openItem("") })
	if ac.docked {
		first = cardKey{id: "item-hide", label: "Hide " + t.Title, glyph: keyWord("»", 15), do: func() { s.foldPane(true) }}
	}
	keys := []cardKey{
		first,
		s.fullKeyFor(ac.page()),
		{id: "item-remove", label: "Remove " + t.Title, glyph: keyWord("×", 17), do: func() { s.closing, s.closeErr = id, "" }},
	}
	return headBar(c, k, []barTool{pin}, keys, sw, float64(g.toolY)+float64(g.toolH)/2)
}

// itemBackWord is where closing the open artifact's card goes, in a word for its ‹: the pane's
// own pinned card when it takes the place back, else the conversation the card stands by or over.
func (s *Store) itemBackWord() string {
	if s.twoPanes() && !s.panePrefOf(s.paneWorkspace()).Folded {
		if def := s.paneDefault(); def != "" && def != s.item {
			if title := s.titleOfItem(def); title != "" {
				return title
			}
		}
	}
	if s.full != "" {
		if a, ok := s.agentInFleet(s.full); ok {
			return a.Name
		}
	}
	return "agents"
}

// itemPinErrH is the band under the head that says why a pin was refused.
const itemPinErrH = 24.0

// pinRefusal draws why the Mac refused this card's pin, in a band under the head, and answers
// the band's height: the body moves down for it. Nothing, and 0, when no pin was refused.
func (ac artifactCard) pinRefusal(sw float64, g fullGeo) float64 {
	s, c, k := ac.s, ac.c, ac.k
	st := s.deep.arts
	if st.pinErr == "" || st.pinErrFor != ac.t.ID {
		return 0
	}
	top := float64(g.rule) + 1
	At(ui.Text(c, st.pinErr).Font(Mono).FontSize(11).LineHeight(1.3).TextColor(k.Wait).SingleLine().Width(float32(sw)-2*g.faceX).
		Key("item-pin-error").Label(st.pinErr).Tooltip(st.pinErr), float64(g.faceX), top+4)
	At(ui.Box(c).Size(float32(sw), 1).Background(k.Hair2).PassThrough(), 0, top+itemPinErrH-1)
	return itemPinErrH
}

// body is what the card holds, from top down to the sheet's foot: the note, or the page.
func (ac artifactCard) body(sw, sh float64, g fullGeo, top float64) {
	s, c, k, t := ac.s, ac.c, ac.k, ac.t
	bw, bh := float32(sw), float32(sh-top)
	if bh <= 0 {
		return
	}
	At(ui.Box(c).Size(bw, bh).Children(func() {
		if t.Kind == "note" {
			s.noteBody(c, k, t, ac.card, bw, bh)
			return
		}
		s.browserBody(c, k, t, ac.card, bw, bh)
		// The page's copy, drawn over the canvas (p2_replica.go): the face is under the card's
		// head and its tab strip, in window coordinates. Off unless asked, and never beside a
		// conversation: the copy is the whole stage's.
		if s.replica.on && !s.fullCol {
			s.replica.seen = true
			strip := s.browserStripH(ac.page())
			s.p2ReplicaRect(t.ID, ui.Rect{X: float32(ac.x), Y: float32(ac.y+top) + strip, W: bw, H: bh - strip})
		}
	}), 0, top)
}

// itemFace is an item's face (zoom.css · .zv-fv-face): a note's ¶, a page's initial on the seal.
func (s *Store) itemFace(c *ui.Context, k Ink, t thing, d float32) ui.Element {
	size := min(16, d*0.5)
	if t.Kind == "note" {
		return ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "¶").Font(Mono).FontSize(size).FontWeight(600).TextColor(k.Ink)
		})
	}
	initial := strings.ToUpper(string([]rune(t.Title + " ")[0]))
	// full-views.css · .zv-fv-face.browser: the seal, whichever page it is (its tint is the dot's).
	return ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Seal).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, initial).Font(Mono).FontSize(size).FontWeight(600).TextColor(k.Card)
	})
}

// itemPager is the artifacts' pager under a card (ItemDeck.tsx · ItemPager): a pip for each, a
// page's in the seal, a note's a ring, the one shown (cur) a pill; arrows beside them where a
// pointer pages. A deck too long for its row says where it stands instead: "3 / 41".
func (s *Store) itemPager(c *ui.Context, k Ink, ids []string, things map[string]thing, cur string, w, y float64, arrows bool) {
	if len(ids) < 2 {
		return
	}
	at := 0
	for i, id := range ids {
		if id == cur {
			at = i
		}
	}
	// The card's arrows (full_card.go): they stop at the deck's ends, as the agents' do.
	arrow := func(glyph, label string, d int) {
		off := at+d < 0 || at+d > len(ids)-1
		deckArrow(c, k, "item-pager-"+label, glyph, label, off, func() { s.openItem(ids[at+d]) })
	}
	const arrowsW, countW = 2*24 + 12, 64.0
	dotsW := 8.0 + 20*float64(len(ids)) + 10
	span := dotsW
	if arrows {
		span += arrowsW
	}
	counted := span > w-16
	if counted {
		arrows, span = true, countW+arrowsW
	}
	At(ui.Row(c).Height(30).Gap(6).AlignItems(ui.Center).Children(func() {
		if arrows {
			arrow("‹", "Previous", -1)
		}
		if counted {
			words := fmt.Sprintf("%d / %d", at+1, len(ids))
			ui.Row(c.Key("item-pager-count")).Size(countW, 24).Radius(k.R(13)).Background(k.Ink.Alpha(0.1)).AlignItems(ui.Center).Justify(ui.Center).
				Label(words + " artifacts").Children(func() {
				ui.Text(c, words).Font(Mono).FontSize(10.5).LineHeight(1).TextColor(k.InkSoft).NoWrap()
			})
		} else {
			ui.Row(c).Height(24).Padding(0, 4).Radius(k.R(13)).Background(k.Ink.Alpha(0.1)).Children(func() {
				for _, id := range ids {
					t, on := things[id], id == cur
					pw := float32(20)
					if on {
						pw = 30
					}
					m := pipSlop(c)
					pipPress(slopBox(c, pw, 24, m), k, m).Draw(func(p *ui.Painter, r ui.Rect) {
						r = m.key(r) // the pip's slot in what takes its press
						d := ui.Rect{X: r.X + (r.W-8)/2, Y: r.Y + 8, W: 8, H: 8}
						switch {
						case on:
							p.Fill(ui.Rect{X: r.X + 5, Y: d.Y, W: 20, H: 8}, k.Ink, k.RF(4))
						case t.Kind == "note":
							p.Stroke(d, k.Muted, k.RF(4), 1.5) // deck.css · .cr-deck-pip::before: inset 1.5px muted
						default: // deck.css · .cr-deck-pip.item.browser: the seal
							p.Fill(d, k.Seal, k.RF(4))
						}
					}).Label(t.Title).OnClick(func() { s.openItem(id) })
				}
			})
		}
		if arrows {
			arrow("›", "Next", 1)
		}
	}), w/2-span/2, y)
}
