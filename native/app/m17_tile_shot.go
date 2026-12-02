package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// M17 · zoom/WorkspaceTileShot.tsx: a workspace tile's picture of a browser is
// the page itself, not a sketch of one — a still of the card, asked for while
// the tile is on show and kept a few seconds (the renderer's thumb store does
// the same, at BROWSER_SNAPSHOT_MS). A note, or a browser with no picture yet,
// keeps the drawn page (deck's own lines).

// m17ShotMs is how long a tile's picture stands before it is asked for again.
const m17ShotMs = 10 * time.Second

type m17Shot struct {
	img  ui.ImageSource
	at   time.Time
	busy bool
}

// m17ShotOf is the page's picture, asking for one when the tile has none or it
// has stood m17ShotMs. Nil while there is none yet.
func (s *Store) m17ShotOf(id string) ui.ImageSource {
	if s.m17.shots == nil {
		s.m17.shots = map[string]*m17Shot{}
	}
	sh := s.m17.shots[id]
	if sh == nil {
		sh = &m17Shot{}
		s.m17.shots[id] = sh
	}
	// Never asked, or the last answer (a picture or a refusal) has stood its
	// time. A refusal waits too: asking again every frame would put a daemon
	// that cannot snapshot the page under one call per frame.
	stale := sh.at.IsZero() || time.Since(sh.at) >= m17ShotMs
	if !stale || sh.busy {
		return sh.img
	}
	casts, ok := s.src.(source.Casts)
	if !ok {
		return sh.img
	}
	sh.busy = true
	s.wakeAfter(m17ShotMs)
	go func() {
		// A source that cannot answer (one that only borrows the interface, as a
		// test's does) says nothing: it must not take the process down.
		defer func() { _ = recover() }()
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		jpeg, err := casts.BrowserStill(ctx, id)
		img, decErr := ui.DecodeImage(jpeg)
		s.update(func() {
			if s.m17.shots == nil {
				s.m17.shots = map[string]*m17Shot{}
			}
			q := s.m17.shots[id]
			if q == nil {
				q = &m17Shot{}
				s.m17.shots[id] = q
			}
			q.busy, q.at = false, time.Now()
			if err == nil && decErr == nil && img != nil {
				q.img = img
			}
		})
	}()
	return sh.img
}
