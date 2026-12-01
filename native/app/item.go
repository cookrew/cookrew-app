package app

import (
	"context"
	"net/url"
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

// openItem shows a browser or note in full; "" leaves it for the artifacts.
func (s *Store) openItem(id string) {
	if s.item == id {
		return
	}
	s.closeCast()
	s.noteEdit = nil
	s.openFull("")
	s.item, s.card = id, ""
	if id != "" {
		s.stop = StopArtifacts
	}
}

// itemCard is the canvas's card for an item, when the canvas is in memory.
func (s *Store) itemCard(id string) *Card {
	if s.Workspace == nil {
		return nil
	}
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].ID == id {
			return &s.Workspace.Nodes[i]
		}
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

// hostOf is a page's host, "" when it has none.
func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Host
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
		s.item = "" // gone: back to the artifacts
		return
	}
	card := s.itemCard(t.ID)
	sw, sh := w-2*deckInset, h-deckInset-deckFoot
	f := func(v float64) float32 { return float32(v) }

	At(ui.Box(c).Size(f(sw), f(sh)).Background(k.Card).Radius(16).Border(1, k.Hair2).Shadow(0, 14, 40, 0, k.Shadow).Clip().Children(func() {
		// The head: its face, its name and what it is, the agent holding it, and the ×.
		At(s.itemFace(c, k, t, 38), 14, 10.9)
		line := "note"
		if t.Kind == "browser" {
			line = t.Title
			if card != nil && card.URL != "" {
				line = bareURL(card.URL)
			} else if t.Host != nil {
				line = *t.Host
			}
		}
		At(ui.Column(c).Children(func() {
			ui.Text(c, t.Title).Font(Serif).FontSize(21).FontWeight(600).LetterSpacing(0.21).LineHeight(1.15).TextColor(k.Ink).SingleLine().Width(f(sw - 64 - 120))
			ui.Text(c, Caps(line)).Font(Mono).FontSize(10.5).LetterSpacing(1.05).LineHeight(1.2).TextColor(k.Muted).SingleLine().Width(f(sw - 64 - 120))
		}), 64, 10)
		for i, o := range t.owners {
			a := byID[o]
			At(ui.Box(c).Size(26, 26).Radius(13).Children(func() {
				Avatar(c, FaceOf(a.ID, a.Harness, InkStatus(a.Phase), a.Orch, "mini"), 26)
			}).Label("Used by "+a.Name).OnClick(func() { s.openFull(a.ID) }), sw-66-float64(i)*30, 16.9)
		}
		At(ui.Box(c).Size(22, 22).Radius(11).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(14).TextColor(k.Muted)
		}), sw-31, 9).Key("item-del").Label("Remove " + t.Title).OnClick(func() { s.closing, s.closeErr = t.ID, "" })
		ui.Box(c).Absolute().Left(0).Top(58.7).Size(f(sw), 1).Background(k.Hair2)

		body := f(sh - 58.7)
		At(ui.Box(c).Size(f(sw), body).Children(func() {
			if t.Kind == "note" {
				s.noteBody(c, k, t, card, f(sw), body)
			} else {
				s.browserBody(c, k, t, card, f(sw), body)
			}
		}), 0, 58.7)
	}), deckInset, deckInset).Key("item-sheet")

	At(ui.Row(c).Height(36).Padding(4, 14, 4, 4).Gap(8).AlignItems(ui.Center).Radius(999).Background(k.Card).Opacity(0.9).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.ShadowSm).Children(func() {
		ui.Box(c).Size(28, 28).Radius(14).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "‹").Font(Serif).FontSize(20).FontWeight(600).TextColor(k.Ink).LineHeight(1)
		}).Key("item-back").Label("Back to artifacts").OnClick(func() { s.openItem("") })
		ui.Text(c, "artifacts").Font(Serif).FontSize(12).Italic().TextColor(k.InkSoft)
	}), w/2-52.4, 10)

	s.itemPager(c, k, ids, things, w, deckInset+sh+6)
	if len(t.owners) > 0 {
		a := byID[t.owners[0]]
		s.prompt(c, k, &a, w, h)
	}
}

// itemFace is an item's face (zoom.css · .zv-fv-face): a note's ¶, a page's initial on its tint.
func (s *Store) itemFace(c *ui.Context, k Ink, t thing, d float32) ui.Element {
	if t.Kind == "note" {
		return ui.Box(c).Size(d, d).Radius(d/2).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "¶").Font(Mono).FontSize(16).FontWeight(600).TextColor(k.Ink)
		})
	}
	initial := strings.ToUpper(string([]rune(t.Title + " ")[0]))
	return ui.Box(c).Size(d, d).Radius(d / 2).Background(tintOf(t.ID)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, initial).Font(Mono).FontSize(16).FontWeight(600).TextColor(k.Card)
	})
}

// itemPager is the item deck's pager (ItemDeck.tsx · ItemPager): a pip for each, tinted as its face.
func (s *Store) itemPager(c *ui.Context, k Ink, ids []string, things map[string]thing, w, y float64) {
	if len(ids) < 2 {
		return
	}
	at := 0
	for i, id := range ids {
		if id == s.item {
			at = i
		}
	}
	step := func(d int) { s.openItem(ids[(at+d+len(ids))%len(ids)]) }
	arrow := func(glyph, label string, d int) {
		ui.Box(c).Size(24, 22).Radius(7).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, glyph).Font(Mono).FontSize(13).TextColor(k.Ink)
		}).Label(label).OnClick(func() { step(d) })
	}
	dotsW := 8.0 + 20*float64(len(ids)) + 10
	At(ui.Row(c).Height(30).Gap(6).AlignItems(ui.Center).Children(func() {
		arrow("‹", "Previous", -1)
		ui.Row(c).Height(24).Padding(0, 4).Radius(13).Background(k.Ink.Alpha(0.1)).Children(func() {
			for _, id := range ids {
				t, on := things[id], id == s.item
				pw := float32(20)
				if on {
					pw = 30
				}
				ui.Box(c).Size(pw, 24).Draw(func(p *ui.Painter, r ui.Rect) {
					d := ui.Rect{X: r.X + (r.W-8)/2, Y: r.Y + 8, W: 8, H: 8}
					switch {
					case on:
						p.Fill(ui.Rect{X: r.X + 5, Y: d.Y, W: 20, H: 8}, k.Ink, 4)
					case t.Kind == "note":
						p.Stroke(ui.Rect{X: d.X + 0.75, Y: d.Y + 0.75, W: 6.5, H: 6.5}, k.Muted, 3.25, 1.5)
					default:
						p.Fill(d, tintOf(id), 4)
					}
				}).Label(t.Title).OnClick(func() { s.openItem(id) })
			}
		})
		arrow("›", "Next", 1)
	}), w/2-(dotsW+2*24+12)/2, y)
}

// ── a note ───────────────────────────────────────────────────────────────

type noteEdit struct {
	id    string
	draft string
	busy  bool
}

func (s *Store) noteBody(c *ui.Context, k Ink, t thing, card *Card, w, h float32) {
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
			ui.Text(c, "Esc to save").Font(Serif).FontSize(12).TextColor(k.Muted)
		default:
			ui.Text(c, "Double-click to edit").Font(Serif).FontSize(12).TextColor(k.Muted)
		}
		ui.Box(c).Size(28, 18).Radius(5).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Box(c).Size(7, 1.5).Background(k.Ink).Margin(4, 0, 0, 0)
		}).Label("Minimize").OnClick(func() { s.openItem("") })
	})
	ui.Box(c).Absolute().Left(0).Top(31).Size(w, 1).Background(k.Hair2)
	if editing {
		e := s.noteEdit
		area := ui.TextAreaBase(c.Key("note-edit-"+t.ID), &e.draft).Label("Note text").Font(Mono).FontSize(13).LineHeight(1.5).
			TextColor(k.Ink).CaretColor(k.Ink).Absolute().Left(14).Top(40).Size(w-28, h-50).AutoFocus()
		if c.Shortcut(0, ui.KeyEscape) {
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
	id, words := e.id, e.draft
	// The canvas shows the words at once; the daemon's state follows.
	if card := s.itemCard(id); card != nil {
		card.Content = words
	}
	s.noteEdit = nil
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		if err := nodes.UpdateNode(ctx, id, map[string]any{"content": words}); err != nil {
			s.update(func() { s.Err = "Could not save the note: " + err.Error() })
		}
	}()
}

// ── a page ───────────────────────────────────────────────────────────────

func (s *Store) browserBody(c *ui.Context, k Ink, t thing, card *Card, w, h float32) {
	address := ""
	if card != nil {
		address = card.URL
	}
	ui.Row(c).Absolute().Left(0).Top(0).Size(w, 52.4).Padding(0, 12).Gap(8).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
		ui.Box(c).Size(8, 8).Radius(4).Background(tintOf(t.ID)).Border(1, k.Rule)
		ui.Column(c).Height(35.4).Padding(3, 9).Grow(1).MinWidth(0).Background(k.Card).Radius(6).Border(1, k.Rule).Children(func() {
			ui.Text(c, bareURL(address)).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.Ink).SingleLine().Width(w - 180)
			ui.Text(c, hostOf(address)).Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine().Width(w - 180)
		}).Label("Address: " + address)
		for _, b := range []struct{ icon, label string }{{"+", "New tab"}, {"⤢", "Full screen"}, {"–", "Minimize"}} {
			bt := ui.Box(c).Size(28, 18).Radius(6).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, b.icon).Font(Mono).FontSize(11).FontWeight(600).TextColor(k.Ink)
			}).Label(b.label)
			if b.label == "Minimize" {
				bt.OnClick(func() { s.openItem("") })
			}
		}
	})
	v := s.castOf(t.ID)
	At(ui.Box(c).Size(w, h-52.4).Children(func() {
		v.view(c, k, t.Title+"'s page", w, h-52.4)
	}), 0, 52.4)
}
