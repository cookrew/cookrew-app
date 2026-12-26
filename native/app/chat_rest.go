package app

import (
	"context"
	"time"
)

// A READ THAT FAILS RESTS BEFORE IT IS MADE AGAIN. Every read of a conversation is asked for by its
// state (a turn is missing, a placeholder is in view), and the state stands while the read fails:
// asked at the next frame or the next build, that is a request a round trip for as long as the line
// or the machine refuses. The rest grows from a second to half a minute, and a read that is
// answered forgets it.

const (
	restFirst = time.Second
	restMost  = 30 * time.Second
)

type readRest struct {
	fails int
	until time.Time
}

func (r *readRest) resting() bool { return time.Now().Before(r.until) }

// failed starts the next rest, and says how long it is.
func (r *readRest) failed() time.Duration {
	d := restMost
	if r.fails < 5 {
		d = restFirst << r.fails
	}
	r.fails++
	r.until = time.Now().Add(d)
	return d
}

func (r *readRest) answered() { *r = readRest{} }

// mendLater makes a failed read of what the follower found missing again when its rest is over: no
// frame may come by then to ask for it.
func (s *Store) mendLater(ctx context.Context, m *chatModel) {
	update := s.update
	time.AfterFunc(m.mendRest.failed()+time.Millisecond, func() {
		if ctx.Err() == nil {
			update(func() {
				if ctx.Err() == nil {
					s.mend(ctx, m)
				}
			})
		}
	})
}
