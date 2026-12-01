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

// m17TileShot is the tile's front page: its bar (the site's initial on its
// tint, the host) and under it the page's picture; no picture, the drawn page
// (deck's lines), so a tile is a tile before anything has answered.
func (s *Store) m17TileShot(c *ui.Context, k Ink, t FleetAttachment, w, h float32) ui.Element {
	return ui.Column(c).Size(w, h).Radius(4).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 1, 2, 0, k.Shadow).Clip().Children(func() {
		ui.Row(c).Height(20).Padding(0, 6).Gap(5).AlignItems(ui.Center).Background(k.Paper2).
			BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
			ui.Box(c).Size(7, 7).Radius(3.5).Background(k.Violet)
			host := t.Title
			if t.Host != nil && *t.Host != "" {
				host = *t.Host
			}
			ui.Text(c, host).Font(Mono).FontSize(8).TextColor(k.InkSoft).NoWrap()
		})
		ui.Box(c).FillWidth().Grow(1).Background(k.Paper).Clip().Children(func() {
			if img := s.m17ShotOf(t.ID); img != nil {
				ui.Image(c, img).Fill().Fit(ui.Cover)
				return
			}
			ui.Column(c).Padding(8, 10).Gap(5).Children(func() {
				ui.Box(c).Size(76, 10).Radius(3).Background(k.Seal).Opacity(0.85)
				for j, wd := range []float32{138, 116, 140, 100, 128, 104} {
					ui.Box(c).Size(wd, 4).Radius(2).Background(k.Hair2).MarginStart(float32(j%3) * 6)
				}
			})
		})
	})
}
