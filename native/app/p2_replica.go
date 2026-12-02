package app

import (
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// THE PAGE REPLICA ON THE CONSOLE (prototype, P2 2026-12-02).
//
// The console is Go on wasm, and MyGo's browsers have no web views, so a
// browser card's native copy (replica/ReplicaFrame.tsx) cannot live inside the
// canvas. This prototype draws it over the canvas instead: a DOM element the
// app owns, placed on the card's box every frame, holding the renderer's own
// replica code (native/replica/stage.ts, bundled to stage.js and embedded).
//
// OFF BY DEFAULT and only in a browser: `?replicaStage=1` on the console's URL
// turns it on (or COOKREW_REPLICA_STAGE=1 read from the page's storage). The
// default picture path is untouched: with the flag off nothing here runs, so a
// cast card is drawn exactly as before.
//
// What is proven (and what is not): the copy is drawn from the wire's own
// messages and the finger reaches the page, because the copy IS a same-origin
// framed document the browser hit-tests. The line is dialled by
// p2ReplicaOpen — the Mac's `/api/browser/<id>/replica` socket through the same
// bridge the cast uses — but nothing on this machine can answer it; see the
// report.

// p2Replica is the stage's state.
type p2Replica struct {
	// on is the flag. Off unless the page asked.
	on bool
	// box is where the card's face is this frame, in window DIPs; nil when no
	// card is open. The stage follows it.
	box *ui4
	// card is the browser card the stage shows (its id), "" for none.
	card string
	// fed counts the messages handed to the copy (a prototype's proof).
	fed int
	// phase is what the copy last said it drew: "loading", "native", "picture".
	phase string
	// why is the reason when it fell back to the picture.
	why string
	// wire is the line to the Mac, when a copy is drawn.
	wire p2ReplicaWire
}

// ui4 is a box in window DIPs.
type ui4 struct{ x, y, w, h float32 }

// p2ReplicaFlag reads the page's switch (a query parameter, then storage).
func p2ReplicaFlag() bool { return p2ReplicaFlagImpl() }

// p2ReplicaLine is the socket to the card's copy; nil until opened, and only a
// copy that is drawn asks for one.
func (s *Store) p2ReplicaLine() *p2ReplicaWire { return &s.replica.wire }

// p2ReplicaWire is the copy's line: what the copy asks its Mac for, JSON text
// both ways (the socket carries the replica's own messages).
type p2ReplicaWire struct {
	line source.CastLine
}

// Send hands one message to the Mac.
func (w *p2ReplicaWire) Send(text string) {
	if w.line == nil {
		return
	}
	var msg map[string]any
	if json.Unmarshal([]byte(text), &msg) == nil {
		w.line.Send(msg)
	}
}

// p2ReplicaOpen opens the card's copy line, once per card: its messages are the
// copy's to draw (p2ReplicaFeed), and what the copy asks for goes back out.
func (s *Store) p2ReplicaOpen(card string) {
	if !s.replica.on || s.replica.card == card {
		return
	}
	s.p2ReplicaClose()
	s.replica.card = card
	if card == "" || s.src == nil {
		return
	}
	lines, ok := s.src.(source.ReplicaLines)
	if !ok {
		return
	}
	s.replica.wire.line = lines.OpenReplica(card, source.CastHandlers{
		OnMessage: func(m map[string]any) {
			raw, err := json.Marshal(m)
			if err != nil {
				return
			}
			s.update(func() { s.p2ReplicaFeed(string(raw)) })
		},
		OnClose: func() { s.update(func() { s.p2ReplicaPhase(`{"kind":"picture","reason":"closed"}`) }) },
	})
}

// p2ReplicaClose lets the line go.
func (s *Store) p2ReplicaClose() {
	if s.replica.wire.line != nil {
		s.replica.wire.line.Close()
		s.replica.wire.line = nil
	}
}

// p2ReplicaFace records where the card's face is, from the element that draws
// it, and keeps the stage there. Only a browser's page has one.
func (s *Store) p2ReplicaFace(r p2Box) {
	if !s.replica.on {
		return
	}
	s.replica.box = &ui4{r.X, r.Y, r.W, r.H}
	s.p2ReplicaPlace()
}

// p2ReplicaGone says no card's face is on screen: the stage goes with it.
func (s *Store) p2ReplicaGone() {
	if !s.replica.on || s.replica.box == nil {
		return
	}
	s.replica.box = nil
	s.p2ReplicaPlace()
}

// p2Box is one element's box (the Draw callback's rect).
type p2Box struct{ X, Y, W, H float32 }

// p2ReplicaBoot opens a card the link named, once the deck has it (the board
// loads after Run): the prototype's way in without walking the UI.
func (s *Store) p2ReplicaBoot(id string) {
	for i := 0; i < 100; i++ {
		opened := false
		s.update(func() {
			_, things, _ := s.itemDeck()
			if _, ok := things[id]; ok && s.item == "" {
				s.openItem(id)
				s.browser.full, s.browser.id = true, id
				opened = true
			}
		})
		if opened {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
}
