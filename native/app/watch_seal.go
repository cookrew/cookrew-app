package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// SIX WORDS, ON THE WATCH AND HERE (WatchSealWords.tsx), and ANOTHER OF YOUR
// COMPUTERS (SealPeerWords.tsx). Both ask the owner's own Mac only.

const (
	watchSealPoll = 1500 * time.Millisecond
	peerSealPoll  = 5 * time.Second
)

type watchSealState struct {
	pending []pendingWatchKey
	busy    bool
	note    string
	polling bool
	seen    time.Time // the last frame that drew the words: the poll stops when they are gone
}

// watchSealWords draws the watches waiting for their words, and asks again
// every 1.5s while they are drawn (the sheet's done stage).
func (s *Store) watchSealWords(c *ui.Context, k Ink, inner float32) {
	ws := &s.m13.seal
	ws.seen = time.Now()
	if seal, ok := s.src.(source.WatchSeal); ok && !ws.polling {
		ws.polling = true
		s.askWatchSeal(seal)
	}
	if len(ws.pending) == 0 && ws.note == "" {
		// The words come by the poll: their place before DONE is kept till then.
		steadyGap(c)
		return
	}
	// .gs-seal-words: each row its .gs-consequence, the words and a .gs-sheet-foot.
	ui.Column(c).Width(inner).Label("Compare the watch's words").Children(func() {
		if ws.note != "" {
			gsPasteError(c, k, ws.note, inner)
		} else {
			steadyGap(c)
		}
		for _, row := range ws.pending {
			row := row
			ui.Column(c).Width(inner).Key("seal-" + row.DeviceID + ":" + row.X).Children(func() {
				p1Consequence(c, k, watchWordsAsk, inner)
				sixWords(c, k, strings.Join(row.Words, " "), inner)
				watchFoot(c, func() {
					p1Btn(c, k, "NOT THE SAME", "ghost", ws.busy, func() { s.answerWatchSeal(row, false) })
					p1Btn(c, k, "SAME WORDS ON THE WATCH", "primary", ws.busy, func() { s.answerWatchSeal(row, true) })
				})
			})
		}
	})
}

// sixWords is .gs-words: no rule of its own, so a paragraph in the sheet's
// 16px Inter and ink, its 1em above (what is under it keeps its own 18).
func sixWords(c *ui.Context, k Ink, words string, inner float32) ui.Element {
	return ui.Box(c).Width(inner).Margin(16, 0, 0, 0).Children(func() {
		ui.Text(c, words).Font(Sans).FontSize(16).LineHeight(1.25).TextColor(k.Ink).Wrap().Width(inner)
	})
}

func (s *Store) askWatchSeal(seal source.WatchSeal) {
	ws := &s.m13.seal
	later(s, 10*time.Second, seal.WatchSealPending, func(raw json.RawMessage, err error) {
		var rows []pendingWatchKey
		if err == nil && json.Unmarshal(raw, &rows) == nil {
			ws.pending = rows
		}
		if time.Since(ws.seen) > 2*watchSealPoll {
			ws.polling = false
			return
		}
		time.AfterFunc(watchSealPoll, func() { s.update(func() { s.askWatchSeal(seal) }) })
	})
}

func (s *Store) answerWatchSeal(row pendingWatchKey, same bool) {
	seal, ok := s.src.(source.WatchSeal)
	ws := &s.m13.seal
	if !ok || ws.busy {
		return
	}
	ws.busy, ws.note = true, ""
	later(s, 15*time.Second, func(ctx context.Context) (json.RawMessage, error) {
		if same {
			return seal.WatchSealConfirm(ctx, row.DeviceID, row.X)
		}
		return seal.WatchSealForget(ctx, row.DeviceID)
	}, func(raw json.RawMessage, err error) {
		ws.busy = false
		if same && err == nil && strings.TrimSpace(string(raw)) != "true" {
			ws.note = watchKeyChanged
		}
		if !ws.polling {
			ws.polling = true
			s.askWatchSeal(seal)
		}
	})
}

// ---- another of your computers

type peerSealState struct {
	waiting []waitingPeer
	busy    bool
	failed  bool
	started bool
}

// followSealPeers asks this Mac every 5s whether a computer waits (SealPeerWords' effect).
func (s *Store) followSealPeers() {
	peers, ok := s.src.(source.SealPeers)
	ps := &s.m13.peers
	if !ok || ps.started {
		return
	}
	ps.started = true
	var ask func()
	ask = func() {
		later(s, 10*time.Second, peers.SealPeersWaiting, func(raw json.RawMessage, err error) {
			var rows []waitingPeer
			if err == nil && json.Unmarshal(raw, &rows) == nil {
				ps.waiting = rows
			}
			if s.ctx.Err() == nil {
				time.AfterFunc(peerSealPoll, func() { s.update(ask) })
			}
		})
	}
	ask()
}

// compareSealPeer shows the six words of another of the account's desktops, asked for at
// its row in Account → Devices. The sheet comes with the answer, not the next round.
func (s *Store) compareSealPeer(id string) {
	peers, ok := s.src.(source.SealPeers)
	p := s.account.sheet
	if !ok || p.busy {
		return
	}
	p.busy = true
	later(s, 30*time.Second, func(ctx context.Context) (json.RawMessage, error) {
		if raw, err := peers.SealPeerCompare(ctx, id); err != nil || strings.TrimSpace(string(raw)) != "true" {
			return nil, errors.New("this computer could not show the words")
		}
		return peers.SealPeersWaiting(ctx)
	}, func(raw json.RawMessage, err error) {
		p.busy = false
		var rows []waitingPeer
		if err == nil {
			err = json.Unmarshal(raw, &rows)
		}
		if err != nil {
			p.problem = "The words could not be shown. Try again."
			return
		}
		s.account.sheet = nil
		s.m13.peers.waiting = rows
	})
}

func (s *Store) answerSealPeer(id, answer string) {
	peers, ok := s.src.(source.SealPeers)
	ps := &s.m13.peers
	if !ok || ps.busy {
		return
	}
	ps.busy = true
	later(s, 30*time.Second, func(ctx context.Context) (json.RawMessage, error) { return peers.SealPeerAnswer(ctx, id, answer) },
		func(raw json.RawMessage, err error) {
			ps.busy = false
			if err != nil {
				raw = json.RawMessage("false")
			}
			ps.failed = peerAnswerFailed(answer, raw)
			later(s, 10*time.Second, peers.SealPeersWaiting, func(raw json.RawMessage, err error) {
				var rows []waitingPeer
				if err == nil && json.Unmarshal(raw, &rows) == nil {
					ps.waiting = rows
				}
			})
		})
}

// sealPeerSheet is SealPeerSheet: a block not written whole first, then a computer waiting.
func (s *Store) sealPeerSheet(c *ui.Context, k Ink, w, h float32) {
	s.followSealPeers()
	ps := &s.m13.peers
	var peer *waitingPeer
	if len(ps.waiting) > 0 {
		peer = &ps.waiting[0]
	}
	if !ps.failed && peer == nil {
		return
	}
	// Both are .gs-sheet.gs-small.cr-sheet with a head of the title alone (no ✕:
	// a tap outside is not an answer), 25 high.
	if ps.failed {
		dismiss := func() { ps.failed = false }
		if c.Shortcut(0, ui.KeyEnter) {
			dismiss()
			return
		}
		p1SheetFrameHead(c, k, w, h, 420, 25, "The block is not finished", func() { p1HeadTitle(c, k, "Blocked only in part") }, func(inner float32) {
			p1Consequence(c, k, blockedPartly, inner)
			watchFoot(c, func() { p1Btn(c, k, "OK", "primary", false, dismiss) })
		}, nil)
		return
	}
	answerLater := func() { s.answerSealPeer(peer.DeviceID, "later") }
	if !ps.busy && c.Shortcut(0, ui.KeyEscape) {
		answerLater()
		return
	}
	p1SheetFrameHead(c, k, w, h, 420, 25, "Compare words with another computer", func() { p1HeadTitle(c, k, "Another of your computers") }, func(inner float32) {
		peerPara(c, k, peerIntro(peer.DeviceID), -1, inner)
		p1Consequence(c, k, "This computer", inner)
		// The words' 16 under them is what the next paragraph's 6 collapses into.
		sixWords(c, k, strings.Join(peer.Mine, " "), inner).Margin(16, 0, 10, 0)
		p1Consequence(c, k, "The other computer", inner)
		sixWords(c, k, strings.Join(peer.Theirs, " "), inner).Margin(15, 0, 11, 0)
		peerPara(c, k, peerPressNote, -1, inner)
		watchFoot(c, func() {
			p1Btn(c, k, "LATER", "ghost", ps.busy, answerLater)
			p1Btn(c, k, "NOT THE SAME", "ghost", ps.busy, func() { s.answerSealPeer(peer.DeviceID, "not-same") })
			p1Btn(c, k, "SAME WORDS", "primary", ps.busy, func() { s.answerSealPeer(peer.DeviceID, "same") })
		})
	}, nil)
}

// peerPara is p1Consequence with its text dy lower in the same room: Chrome sets
// this sheet's paragraphs at fractional tops (the 402.8-high sheet centred at
// 178.6, 18.75 lines), and three of them land a pixel higher than MyGo puts them.
func peerPara(c *ui.Context, k Ink, text string, dy, w float32) {
	ui.Box(c).Width(w).Margin(5+dy, 0, 1-dy, 0).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(12.5).LineHeight(1.5).TextColor(k.InkSoft).Wrap().Width(w)
	})
}
