package app

import (
	"cmp"
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A browser or a note in full (stage/StageView.tsx · the item deck,
// stage/ItemDeck.tsx · ItemHead, AttachPanel.tsx): the deck's sheet with the
// thing's face, its name and what it is, the agent that holds it, and the ×;
// under it the note (read, or edited on a double click) or the page (its
// address and the live cast). The prompt's words go to its agent.

// openItem shows a browser or note in full; "" leaves it for the place it was opened
// from (full_back.go), or for the artifacts when the trail knows nothing of it.
func (s *Store) openItem(id string) {
	if s.item == id {
		return
	}
	if id == "" {
		s.closeCast()
		s.noteEdit = nil
		s.browser.full = false
		s.leaveFull()
		return
	}
	// A full view opened is a look: news of it is read, whatever path opened it.
	s.m17ItemNews(id)
	s.closeCast()
	s.noteEdit = nil
	s.browser.full = false
	if st := &s.deep.arts; st.pinErrFor != id {
		st.pinErr, st.pinErrFor = "", "" // a refusal is said where it was asked, then let go
	}
	s.openedFull(fullPlace{item: id})
	s.shutFull()
	s.full, s.item, s.card = "", id, ""
	s.stop = StopArtifacts
}

// itemCard is the canvas's card for an item, when the canvas is in memory.
func (s *Store) itemCard(id string) *Card {
	if i := s.nodeAt(id); i >= 0 {
		return &s.Workspace.Nodes[i]
	}
	return nil
}

// itemDeck is the open workspace's items in the artifacts' order, with who holds each.
func (s *Store) itemDeck() ([]string, map[string]thing, map[string]FleetAgent) {
	ws := s.openWorkspace()
	if ws == nil {
		return nil, nil, nil
	}
	items, things := itemsOf(ws, s.canvasOrder(ws))
	ids := make([]string, len(items))
	for i, it := range items {
		ids[i] = it.ID
	}
	byID := map[string]FleetAgent{}
	for _, a := range ws.Agents {
		byID[a.ID] = a
	}
	return ids, things, byID
}

// bareURL is an address without its scheme, as the address plate shows it.
func bareURL(raw string) string {
	for _, p := range []string{"https://", "http://"} {
		raw = strings.TrimPrefix(raw, p)
	}
	return raw
}

func (s *Store) stageItem(c *ui.Context, k Ink, w, h float64) {
	ids, things, byID := s.itemDeck()
	t, ok := things[s.item]
	if !ok {
		s.openItem("") // gone: back where it was opened from (full_back.go)
		return
	}
	card := s.itemCard(t.ID)
	// A phone (deck.css, full-views.css · max-width 700): the sheet 8 from the sides
	// and 10 from the top, 100 over the foot; its head 54 with the name at 13.
	phone := p6Narrow(w) && w <= p6NarrowW && !s.fullCol // the Active column is a desk's, however narrow
	insetX, insetY, foot := deckInset, deckInset, deckFoot
	if s.fullCol {
		foot = fullColFoot // the pager only: the box is the dock's (full_active.go)
	}
	g := p6ItemHead{face: [2]float64{14, 10.9}, who: [2]float64{64, 7}, title: 21, line: 10.5, owner: [2]float64{68, 16.9}, del: [2]float64{32, 8}, rule: 57.7}
	if phone {
		insetX, insetY, foot = 8, 8, 100 // under a bar that stands 51 with the page in full (p6_header_phone.go)
		g = p6ItemHead{face: [2]float64{10, 8}, who: [2]float64{57, 9}, title: 13, line: 10, owner: [2]float64{62, 14}, del: [2]float64{30, 6}, rule: 53}
	}
	sw, sh := w-2*insetX, h-insetY-foot
	const pinSpace = pinSize + 4
	// On a desk with the merged dock the head carries the card's keys, back and close, in the
	// pill the agent's sheet has (full_card.go): × closes the view, removing it is the ⋯ menu's.
	// The pin and the rest stand left of the pill, as they stood left of the ×.
	keys := dockMergedOn && !phone
	if keys {
		g = fullCardItemHead(deskFullGeo) // the agent's head: one height, one face, one toolbar row
	}
	right := g.del[0]
	headKeys := []cardKey{backKey("item-back", s.fullBackWord(), func() { s.openItem("") })}
	if m := s.maxKey(); m != nil {
		headKeys = append(headKeys, *m) // ⤢ as the agent's: the Active column or the whole stage
	}
	headKeys = append(headKeys, closeKey("item-close", t.Title, s.closeItem))
	// A page's head is its browser's too (item_browser_head.go): Full screen takes a round
	// place beside the pin, and the address's + (and the tabs' pill) come out of the name's room.
	browser := t.Kind == "browser"
	page := itemBrowserCard(t, card)
	fullSpace, addrExtra := 0.0, 0.0
	if browser {
		fullSpace, addrExtra = pinSpace, itemAddrExtra(page, !keys)
	}
	pinX, ownerX := sw-right-pinSpace, sw-g.owner[0]-pinSpace-fullSpace
	textW := sw - g.who[0] - 120 - fullSpace
	var tools []barTool
	if keys {
		// One toolbar at the right (head_bar.go): the pin, a page's full screen and ⋯, then the
		// window's keys; the holders' faces stand just left of it.
		tools = s.itemTools(c, k, t, page)
		right = headBarW(tools, len(headKeys))
		ownerX = sw - right - barGap - 26
		textW = ownerX + 26 - g.who[0] - 8
	}
	faces, more := itemHeadFaces(len(t.owners), ownerX-g.who[0]-4-addrExtra)
	if slots := faces + min(more, 1); slots > 0 {
		textW = min(textW, ownerX-float64(slots-1)*itemFaceStep-g.who[0]-4)
	}
	f := func(v float64) float32 { return float32(v) }

	// The sheet: the card both full views stand on (full_card.go).
	sheet, look := s.fullCard(c, k, sw, sh)
	poi := look.poi
	head, faceFont, titleInk, closeRadius := k, look.faceFont, look.titleInk, float32(11)
	if poi {
		closeRadius = 0
	}
	At(sheet.Clip().Children(func() {
		if poi {
			poiHead(c, k, f(sw), f(g.rule))
		}
		// The head: its face, its name and what it is, the agents holding it, the pin and the ×.
		At(s.itemFace(c, k, t, float32(cmp.Or(g.faceD, 38))), g.face[0], g.face[1])
		if browser {
			s.itemBrowserWho(c, head, t, page, g, faceFont, titleInk, max(0, textW), !keys)
			if !keys {
				full := itemRound(c, head, "expand", "browser-Full screen", "Full screen", func() { s.chromeFor(page).full = true })
				At(full, pinX-pinSpace, g.del[1])
			}
		} else {
			At(ui.Column(c).Children(func() {
				ui.Text(c, t.Title).Font(faceFont).FontSize(f(g.title)).FontWeight(600).LetterSpacing(f(g.title * 0.01)).LineHeight(1.15).TextColor(titleInk).SingleLine().Width(f(max(0, textW)))
				ui.Text(c, Caps("note")).Font(Mono).FontSize(f(g.line)).LetterSpacing(f(g.line * 0.1)).LineHeight(1.2).TextColor(head.Muted).SingleLine().Width(f(max(0, textW)))
			}), g.who[0], g.who[1]) // .zv-fv-who sits at 10; MyGo sets the serif and mono 3 lower in their line boxes
		}
		// On a desk the holders' faces are the head's menu (owner 12-20: no ⋯ on an artifact; the
		// avatar at the top right opens the same menu), which opens each holder and the rest.
		press := func(id string) func() {
			if keys {
				return s.toggleMore
			}
			return func() { s.openFull(id) }
		}
		for i, o := range t.owners[:faces] {
			a := byID[o]
			face := ui.Box(c).Size(26, 26).Radius(k.R(13)).Children(func() {
				s.inkFace(c, FaceOf(a.ID, a.Harness, InkStatus(a.Phase), a.Orch, "mini"), 26, InkStatus(a.Phase))
			}).Label("Used by " + a.Name)
			if keys {
				face.Tooltip("Used by " + a.Name + " · menu")
			}
			At(tapButton(face, k.Ink, k.R(13), false, press(a.ID)), ownerX-float64(i)*itemFaceStep, g.owner[1])
		}
		if more > 0 {
			// The rest as a count, where the next face would stand.
			label := fmt.Sprintf("Used by %d more", more)
			plate := k.Paper
			if poi {
				plate = head.Card
			}
			count := ui.Box(c.Key("item-owners-more")).Size(26, 26).Radius(k.R(13)).Background(plate).Border(1, head.Hair2).
				AlignItems(ui.Center).Justify(ui.Center).Label(label).Tooltip(label).Children(func() {
				ui.Text(c, fmt.Sprintf("+%d", more)).Font(Mono).FontSize(10).FontWeight(600).TextColor(head.InkSoft).NoWrap()
			})
			if keys {
				tapButton(count, k.Ink, k.R(13), false, s.toggleMore)
			}
			At(count, ownerX-float64(faces)*itemFaceStep, g.owner[1])
		}
		if !keys {
			At(s.pinButton(c, head, "item-pin-"+t.ID, t.ID, t.Title).Background(head.GlassCard()).Border(1, head.Hair2).Radius(k.R(pinSize/2)), pinX, g.del[1])
		}
		// A pin the Mac refused says why in a band under the head; the body moves down for it.
		band := 0.0
		if st := s.deep.arts; st.pinErr != "" && st.pinErrFor == t.ID {
			band = itemPinErrH
			At(ui.Text(c, st.pinErr).Font(Mono).FontSize(11).LineHeight(1.3).TextColor(k.Wait).SingleLine().Width(f(sw-2*g.face[0])).
				Key("item-pin-error").Label(st.pinErr).Tooltip(st.pinErr), g.face[0], g.rule+5)
			ui.Box(c).Absolute().Left(0).Top(f(g.rule+band)).Size(f(sw), 1).Background(k.Hair2)
		}
		// No "open in a real browser" here: BrowserLayer.tsx hands that to the mobile frame's
		// actions and the canvas card's corner (BrowserNode), never this sheet's head.
		if keys {
			headBar(c, head, tools, headKeys, sw, g.del[1]+11) // the card's toolbar (head_bar.go)
		} else {
			// A phone's head keeps the ×, as the agent's sheet's (full.go · fullDelKey).
			del := ui.Box(c).Size(22, 22).Radius(k.R(closeRadius)).Background(head.Card).Border(1, head.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(head.Muted)
			}).Key("item-del").Label("Remove " + t.Title)
			At(tapButton(del, head.Ink, k.R(closeRadius), false, func() { s.closing, s.closeErr = t.ID, "" }), sw-g.del[0], g.del[1])
		}
		if !poi {
			ui.Box(c).Absolute().Left(0).Top(f(g.rule)).Size(f(sw), 1).Background(k.Hair2).ZIndex(1) // the head's own bottom edge (.zv-fv-head), over the body's first row
		}

		body := f(sh - g.rule - 1 - band)
		At(ui.Box(c).Size(f(sw), body).Children(func() {
			if t.Kind == "note" {
				s.noteBodyIn(c, k, t, card, f(sw), body, false) // the head has its keys
			} else {
				s.sheetNoCorner = keys // the page's ↗ is the menu's on a desk (full_card.go · itemMoreRows)
				s.browserBodyIn(c, k, t, card, f(sw), body, true)
				s.sheetNoCorner = false
				// The page's copy, drawn over the canvas (p2_replica.go): the face is under the
				// card's head (which is the browser's) and its tab strip, in window coordinates. Off unless asked.
				if s.replica.on && !s.fullCol {
					s.replica.seen = true
					head := s.browserStripH(page)
					s.p2ReplicaRect(t.ID, ui.Rect{X: float32(insetX), Y: float32(insetY + g.rule + 1 + band + float64(head)), W: f(sw), H: body - head})
				}
			}
		}), 0, g.rule+1+band)
	}), insetX, insetY).Key("item-sheet")

	// On a phone the way back is the header's (zoom.css · max-width 700: the full view's
	// controls are hidden), and the pager has no arrows (deck.css · .cr-deck-arrow).
	if phone {
		if !s.pr.trayUp { // the box's tray stands there while it is up (full.go · fullWhere)
			s.itemPagerAt(c, k, ids, things, w, insetY+sh+9-3, false) // the 24 dots 9 under the sheet, in their 30 row
		}
		return
	}

	if keys {
		s.itemPager(c, k, ids, things, w, insetY+sh+6) // the way back is the head's keys
		return
	}
	backWord := s.fullBackWord()
	At(ui.Row(c).Height(36).Padding(4, 14, 4, 4).Gap(8).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Card).Opacity(0.9).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.shadow(k.ShadowSm)).Children(func() {
		tapFeel(ui.Box(c).Size(28, 28).Radius(k.R(14)).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "‹").Font(k.face()).FontSize(20).FontWeight(600).TextColor(k.Ink).LineHeight(1)
		}).Key("item-back").Label("Back to "+backWord).OnClick(func() { s.openItem("") }), k.Ink, k.R(14))
		ui.Text(c, backWord).Font(k.face()).FontSize(12).Italic().TextColor(k.InkSoft)
	}), w/2-52.4, 10)

	s.itemPager(c, k, ids, things, w, insetY+sh+6)
	// The prompt: its latest user holds it open, nobody's item folds it into the corner (view.go · promptCorner).
}

// itemFace is an item's face (zoom.css · .zv-fv-face): a note's ¶, a page's initial on its tint.
func (s *Store) itemFace(c *ui.Context, k Ink, t thing, d float32) ui.Element {
	if t.Kind == "note" {
		return ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "¶").Font(Mono).FontSize(16).FontWeight(600).TextColor(k.Ink)
		})
	}
	initial := strings.ToUpper(string([]rune(t.Title + " ")[0]))
	// full-views.css · .zv-fv-face.browser: the seal, whichever page it is (its tint is the dot's).
	return ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Seal).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, initial).Font(Mono).FontSize(16).FontWeight(600).TextColor(k.Card)
	})
}

// itemPager is the item deck's pager (ItemDeck.tsx · ItemPager): a pip for each: a browser's in the seal, a note's a ring.
func (s *Store) itemPager(c *ui.Context, k Ink, ids []string, things map[string]thing, w, y float64) {
	s.itemPagerAt(c, k, ids, things, w, y, true)
}

// itemPagerAt is the pager with or without its arrows (a phone has none).
func (s *Store) itemPagerAt(c *ui.Context, k Ink, ids []string, things map[string]thing, w, y float64, arrows bool) {
	if len(ids) < 2 {
		return
	}
	at := 0
	for i, id := range ids {
		if id == s.item {
			at = i
		}
	}
	// The card's arrows (full_card.go): they stop at the deck's ends, as the agents' do.
	arrow := func(glyph, label string, d int) {
		off := at+d < 0 || at+d > len(ids)-1
		deckArrow(c, k, "item-pager-"+label, glyph, label, off, func() { s.openItem(ids[at+d]) })
	}
	dotsW := 8.0 + 20*float64(len(ids)) + 10
	span := dotsW + 2*24 + 12
	if !arrows {
		span = dotsW
	}
	At(ui.Row(c).Height(30).Gap(6).AlignItems(ui.Center).Children(func() {
		if arrows {
			arrow("‹", "Previous", -1)
		}
		ui.Row(c).Height(24).Padding(0, 4).Radius(k.R(13)).Background(k.Ink.Alpha(0.1)).Children(func() {
			for _, id := range ids {
				t, on := things[id], id == s.item
				pw := float32(20)
				if on {
					pw = 30
				}
				pipPress(ui.Box(c).Size(pw, 24), k).Draw(func(p *ui.Painter, r ui.Rect) {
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
		if arrows {
			arrow("›", "Next", 1)
		}
	}), w/2-span/2, y)
}

// The head's holders: a face every itemFaceStep leftwards from the pin, at
// most itemFacesMax and a "+N" for the rest, fewer where the name would keep
// less than itemTitleMin (a phone's 320 with six holders; note-qa round 1).
const (
	// itemPinErrH is the band under the head that says why a pin was refused.
	itemPinErrH   = 24.0
	itemFaceStep  = 30.0
	itemFacesMax  = 3
	itemTitleMin  = 88.0
	itemSlotsMost = itemFacesMax + 1
)

// itemHeadFaces is how many of n holders show their face and how many the
// count stands for, with room between the name's left and the first face's right.
func itemHeadFaces(n int, room float64) (faces, more int) {
	if n <= 0 {
		return 0, 0
	}
	slots := max(1, min(itemSlotsMost, 1+int((room-itemTitleMin)/itemFaceStep)))
	if n <= slots {
		return n, 0
	}
	return slots - 1, n - (slots - 1)
}

// p6ItemHead is where the sheet's head puts its parts, inside its 1 px border:
// the face, the name's column (its left and top), the name's and the line's
// sizes, the users' right edge and top, the ×'s, and the head's bottom rule.
type p6ItemHead struct {
	face, who   [2]float64
	faceD       float64 // the face's size (38 when unset)
	title, line float64
	owner, del  [2]float64
	rule        float64
}

// ── a note ───────────────────────────────────────────────────────────────

type noteEdit struct {
	id    string
	draft string
	typed string // the editor's words as they stood when it was closed: a refused save opens it on them again
	busy  bool
}

func (s *Store) noteBody(c *ui.Context, k Ink, t thing, card *Card, w, h float32) {
	s.noteBodyIn(c, k, t, card, w, h, true)
}

// noteBodyIn is noteBody, with the place's round keys (art_full.go · placeKeys) where the note
// stands under a small head of its own (the panel under a transcript, a float; not the rail, and
// not the sheet, whose head has them).
func (s *Store) noteBodyIn(c *ui.Context, k Ink, t thing, card *Card, w, h float32, keyed bool) {
	if s.artFullOf(c, k, t, card, w, h) {
		return // the note is over the window, alone (art_full.go); this place keeps its room
	}
	content := ""
	locked := false
	if card != nil {
		content, locked = card.Content, card.Locked
	}
	editing := s.noteEdit != nil && s.noteEdit.id == t.ID
	ui.Row(c).Absolute().Left(0).Top(0).Size(w, 31).Padding(0, 10, 0, 14).Gap(14).AlignItems(ui.Center).Justify(ui.End).Children(func() {
		switch {
		case locked:
			ui.Text(c, "locked").Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(k.Muted)
		case editing:
			ui.Text(c, "Esc to save").Font(k.face()).FontSize(12).TextColor(k.Muted)
		default:
			ui.Text(c, "Double-click to edit").Font(k.face()).FontSize(12).TextColor(k.Muted)
		}
		s.artifactOpenHere(c, k, t.ID, t.Title)
		if !keyed || card == nil {
			return
		}
		keysPill(c, k, "note-keys", s.placeKeys(t, *card))
	})
	ui.Box(c).Absolute().Left(0).Top(31).Size(w, 1).Background(k.Hair2)
	if editing {
		e := s.noteEdit
		area := imeTextAreaBase(c.Key("note-edit-"+t.ID), &e.draft).Label("Note text").Font(Mono).FontSize(13).LineHeight(1.5).
			TextColor(k.Ink).CaretColor(k.Ink).Absolute().Left(14).Top(40).Size(w-28, h-50).AutoFocus()
		if c.Shortcut(0, ui.KeyEscape) {
			e.typed = e.draft
			if len(secretSlotsOf(content)) > 0 {
				// A secret note's editor holds its words; its slots stay lines of their own (withWords).
				if e.draft == withoutSlotLines(content) {
					e.draft = content
				} else {
					e.draft = withWords(content, e.draft)
				}
			}
			s.saveNote(e, content)
		}
		_ = area
		return
	}
	ui.Scroll(c).Absolute().Left(0).Top(32).Size(w, h-32).Children(func() {
		ui.Column(c).Width(w).Padding(14, 14, 18, 14).Children(func() {
			// A SECRET NOTE: its words, then its vault, in one scroll (AttachPanel.tsx).
			if card != nil && len(secretSlotsOf(content)) > 0 {
				NoteMarkdown(c, k, withoutSlotLines(content), w-28)
				s.secretVault(c, k, card, w-28)
				return
			}
			NoteMarkdown(c, k, content, w-28)
		})
	}).Label("Note: " + t.Title).HandleInput(func(ev ui.InputEvent) bool {
		if ev.Kind == ui.InputPointerDown && ev.Clicks == 2 && !locked && card != nil {
			draft := content
			if len(secretSlotsOf(content)) > 0 {
				draft = withoutSlotLines(content)
			}
			s.noteEdit = &noteEdit{id: t.ID, draft: draft}
			return true
		}
		return false
	})
}

// saveNote writes the note's words when they changed (node:update; POST /api/nodes/:id).
func (s *Store) saveNote(e *noteEdit, was string) {
	if e.busy {
		return
	}
	if e.draft == was {
		s.noteEdit = nil
		return
	}
	nodes, ok := s.src.(source.Nodes)
	if !ok {
		s.noteEdit = nil
		return
	}
	e.busy = true
	id, words, typed := e.id, e.draft, e.typed
	// The canvas shows the words at once; the daemon's state follows.
	if card := s.itemCard(id); card != nil {
		card.Content = words
	}
	s.noteEdit = nil
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		if err := nodes.UpdateNode(ctx, id, map[string]any{"content": words}); err != nil {
			s.update(func() { s.noteNotSaved(id, was, words, typed, err) })
		}
	}()
}

// noteNotSaved is a save the machine refused: the card goes back to the words
// it holds, and the editor opens again on what was typed, so nothing typed is
// lost to the next read of the machine. A person who has moved on to another
// card, or is typing in the note again, is left where they are.
func (s *Store) noteNotSaved(id, was, words, typed string, err error) {
	s.Err = "Could not save the note: " + err.Error()
	if card := s.itemCard(id); card != nil && card.Content == words {
		card.Content = was
	}
	if s.item == id && s.noteEdit == nil {
		s.noteEdit = &noteEdit{id: id, draft: typed}
	}
}
