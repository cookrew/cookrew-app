package noteline

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// Path is the machine's route (src/main/note-line-routes.ts).
const Path = "/api/notes/stream"

const (
	// Stale is a line that said nothing for this long: three of its 40 s beats, and some.
	Stale      = 130 * time.Second
	firstWait  = 2 * time.Second
	knownWait  = 2 * time.Minute  // the longest wait for a machine that has answered
	otherWait  = 15 * time.Minute // and for one that has not, since the app started
	refusedFor = 30 * time.Minute // a machine without this route (an older Cookrew), or that refused
)

// Dial holds the line open until it ends (api.Client.Stream).
type Dial func(ctx context.Context, emit func(api.Event), opened func()) error

// Heard is what a line hears; each may be nil. They are called from the line's own goroutine.
type Heard struct {
	Standing func(Standing)
	Note     func(Note)
	Clear    func(tag string)
	// Served says whether the machine has this line: true as it opens, false when it answers without it.
	Served func(bool)
}

// Line is kept to one machine for as long as Run runs.
//
// A phone asleep stops this process's clocks between one packet and the next, so a wait counted here
// can last far longer than it says. Kick is the phone's own alarm, or its network changing: it ends
// a wait, and a line gone silent by the wall's clock.
type Line struct {
	Dial Dial
	On   Heard

	mu    sync.Mutex
	heard time.Time // on the wall's clock
	end   context.CancelFunc
	wake  chan struct{}
}

// wall is now without the process's own clock, which stops as the phone sleeps.
func wall() time.Time { return time.Now().Round(0) }

// Kick looks at the line again: a wait ends now, and so does a line silent past Stale, or any at
// all with anew (the network it was on is gone).
func (l *Line) Kick(anew bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.end != nil && (anew || wall().Sub(l.heard) > Stale) {
		l.end()
	}
	if l.wake != nil {
		select {
		case l.wake <- struct{}{}:
		default:
		}
	}
}

// Run keeps the line until ctx ends.
func (l *Line) Run(ctx context.Context) {
	l.mu.Lock()
	l.wake = make(chan struct{}, 1)
	l.mu.Unlock()
	wait, known := firstWait, false
	for ctx.Err() == nil {
		select { // what kicked the line that just ended does not cut the next wait short as well
		case <-l.wake:
		default:
		}
		opened, err := l.once(ctx)
		if opened {
			wait, known = firstWait, true
		}
		pause := wait
		var said *api.HTTPError
		if errors.As(err, &said) && (said.Status == http.StatusNotFound || said.Status == http.StatusForbidden || said.Status == http.StatusUnauthorized) {
			pause = refusedFor
			if l.On.Served != nil && said.Status == http.StatusNotFound {
				l.On.Served(false)
			}
		}
		longest := otherWait
		if known {
			longest = knownWait
		}
		wait = min(wait*2, longest)
		t := time.NewTimer(pause)
		select {
		case <-ctx.Done():
		case <-t.C:
		case <-l.wake:
		}
		t.Stop()
	}
}

func (l *Line) once(ctx context.Context) (opened bool, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	l.mu.Lock()
	l.end, l.heard = cancel, wall()
	l.mu.Unlock()
	defer func() {
		l.mu.Lock()
		l.end = nil
		l.mu.Unlock()
	}()
	go func() {
		t := time.NewTicker(Stale / 4)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				l.mu.Lock()
				silent := wall().Sub(l.heard) > Stale
				l.mu.Unlock()
				if silent {
					cancel()
					return
				}
			}
		}
	}()
	err = l.Dial(ctx, l.event, func() {
		opened = true
		if l.On.Served != nil {
			l.On.Served(true)
		}
	})
	return opened, err
}

func (l *Line) event(e api.Event) {
	l.mu.Lock()
	l.heard = wall()
	l.mu.Unlock()
	switch e.Name {
	case "standing":
		var s Standing
		if json.Unmarshal(e.Data, &s) == nil && l.On.Standing != nil {
			l.On.Standing(s)
		}
	case "note":
		var n Note
		if json.Unmarshal(e.Data, &n) == nil && n.Tag != "" && l.On.Note != nil {
			l.On.Note(n)
		}
	case "clear":
		var c struct {
			Tag string `json:"tag"`
		}
		if json.Unmarshal(e.Data, &c) == nil && c.Tag != "" && l.On.Clear != nil {
			l.On.Clear(c.Tag)
		}
	}
}
