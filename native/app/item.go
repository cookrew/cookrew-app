package app

import (
	"context"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A browser or a note of the open workspace: which one is open as a card (openItem), the deck
// they page through, and a note's words, read or edited. The card itself is artifact_card.go's,
// and where it stands artifact_pane.go's.

// openItem opens a browser or a note as its card: beside the conversation on a desk with room,
// over it elsewhere (artifact_pane.go). "" closes the card the person opened. The agent in
// full stays as it is: the two are apart (owner 12-25), so one is read while the other is used.
func (s *Store) openItem(id string) {
	if id == "" {
		s.closeItem()
		return
	}
	if s.item == id {
		return
	}
	// A full view opened is a look: news of it is read, whatever path opened it.
	s.itemViewed(id)
	if st := &s.deep.arts; st.pinErrFor != id {
		st.pinErr, st.pinErrFor = "", "" // a refusal is said where it was asked, then let go
	}
	// The pane's own pinned card is already there, or only hidden: it shows, and nothing is opened over it.
	if s.item == "" && s.twoPanes() && s.paneDefault() == id && !(s.fullMax && s.full != "") {
		s.foldPane(false)
		return
	}
	s.closeCast()
	s.noteEdit = nil
	s.browser.full = false
	// An agent over the whole stage gives it back: the card stands beside it, or over it.
	s.item, s.card, s.fullMax = id, "", false
	if s.stop != StopAgents {
		s.stop = StopAgents // the card stands on the workspace's page
	}
}

// closeItem closes the card the person opened: the conversation it stood over shows again, or
// the pane's own pinned card takes its place back.
func (s *Store) closeItem() {
	if s.item == "" {
		return
	}
	s.closeCast()
	s.noteEdit = nil
	s.browser.full = false
	s.item = ""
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

// ── a note ───────────────────────────────────────────────────────────────

type noteEdit struct {
	id    string
	draft string
	typed string // the editor's words as they stood when it was closed: a refused save opens it on them again
	busy  bool
}

// noteBody is a note in its card: a line of what can be done over its words, then the words,
// read, or edited after a double click (Esc saves).
func (s *Store) noteBody(c *ui.Context, k Ink, t thing, card *Card, w, h float32) {
	if s.artFullOf(c, k, t, card, w, h) {
		return // the note is over the window, alone (art_full.go); this place keeps its room
	}
	content := ""
	locked := false
	if card != nil {
		content, locked = card.Content, card.Locked
	}
	// A note that came as its head is read, never edited, until its words are all here (note_bodies.go).
	whole := noteIsWhole(card)
	editing := s.noteEdit != nil && s.noteEdit.id == t.ID
	ui.Row(c).Absolute().Left(0).Top(0).Size(w, 31).Padding(0, 10, 0, 14).Gap(14).AlignItems(ui.Center).Justify(ui.End).Children(func() {
		switch {
		case locked:
			ui.Text(c, "locked").Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(k.Muted)
		case !whole:
			ui.Text(c, "Reading the note…").Font(k.face()).FontSize(12).TextColor(k.Muted)
		case editing:
			ui.Text(c, "Esc to save").Font(k.face()).FontSize(12).TextColor(k.Muted)
		default:
			ui.Text(c, "Double-click to edit").Font(k.face()).FontSize(12).TextColor(k.Muted)
		}
	})
	ui.Box(c).Absolute().Left(0).Top(31).Size(w, 1).Background(k.Hair2)
	if editing {
		e := s.noteEdit
		area := imeTextAreaBase(c.Key("note-edit-"+t.ID), &e.draft).Label("Note text").Font(Mono).FontSize(13).LineHeight(1.5).
			TextColor(k.Ink).CaretColor(k.Ink).Absolute().Left(14).Top(40).Size(w-28, h-50).AutoFocus()
		if c.Shortcut(0, ui.KeyEscape) && whole {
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
				noteRestComing(c, k, whole)
				return
			}
			NoteMarkdown(c, k, content, w-28)
			noteRestComing(c, k, whole)
		})
	}).Label("Note: " + t.Title).HandleInput(func(ev ui.InputEvent) bool {
		if ev.Kind == ui.InputPointerDown && ev.Clicks == 2 && !locked && card != nil && whole {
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

// saveNote writes the note's words when they changed (POST /api/nodes/:id).
func (s *Store) saveNote(e *noteEdit, was string) {
	if e.busy {
		return
	}
	// Never from a head: what is typed stays in the editor until the note's words are all here.
	if !noteIsWhole(s.itemCard(e.id)) {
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
	s.holdNote(id, words)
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

// noteRestComing says under a note's head that the rest is being read.
func noteRestComing(c *ui.Context, k Ink, whole bool) {
	if !whole {
		ui.Text(c, "Reading the rest of this note…").Font(Mono).FontSize(11).TextColor(k.Muted).Margin(12, 0, 0, 0).Label("Reading the rest of this note")
	}
}
