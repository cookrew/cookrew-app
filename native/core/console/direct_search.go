package console

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// How a direct line is looked for (the old console's race-loop.ts, in short):
// at once when the session opens, then again after waits that grow while
// nothing opens.
const (
	directDialTimeout = 20 * time.Second
	// A public dial may knock twice (stun, then turn), each waiting for its candidates and its link.
	directPublicDialTimeout = 45 * time.Second
	directFirstWait         = 30 * time.Second // after an answer that proved nothing; directWaits after any other miss
	directLongestWait       = 10 * time.Minute
	directAfterEnd          = 2 * time.Second
	// How often the device's network is looked at (directSearch.network): on another
	// network a line is looked for at once, and an open one is let go and dialled again.
	directNetworkEvery = 3 * time.Second
)

// The first waits after a miss; then the wait doubles, up to directLongestWait.
var directWaits = []time.Duration{10 * time.Second, 20 * time.Second, 30 * time.Second, time.Minute}

// directWait is how long to wait after so many rounds in a row found no line.
// Quick at first (a phone just come home, a computer just woken), as slow as
// ever in the end: each answered knock holds a peer on the machine for 30 s,
// and a device that can never go direct would ask all day.
func directWait(misses int) time.Duration {
	if misses <= len(directWaits) {
		return directWaits[max(misses, 1)-1]
	}
	return doubled(directWaits[len(directWaits)-1], misses-len(directWaits))
}

// unboundWait is directWait for a machine whose answer did not prove itself:
// every knock hands the relay both ends' addresses.
func unboundWait(misses int) time.Duration { return doubled(directFirstWait, misses-1) }

func doubled(wait time.Duration, times int) time.Duration {
	for ; times > 0 && wait < directLongestWait; times-- {
		wait *= 2
	}
	return min(wait, directLongestWait)
}

// safeDial is dial, with a panic inside it (a browser that lacks a call the
// link needs, a platform's network refusing to be read) taken as no line: the
// session stays on the relay instead of the app ending.
func safeDial(ctx context.Context, dial DirectDial, machine string, public bool, knock DirectKnock) (line DirectLine, err error) {
	defer func() {
		if said := recover(); said != nil {
			line, err = nil, fmt.Errorf("console: the direct line's dial panicked: %v", said)
		}
	}()
	return dial(ctx, machine, public, knock)
}

// carriedSession is the sealed session a direct line is looked for (seal2 · Link).
type carriedSession interface {
	Closed() bool
	// Done closes a moment after the session closed, once what was sealed has left.
	Done() <-chan struct{}
	// Rehome asks its long answer again, through whatever carries it now.
	Rehome()
}

// resting is when nothing is looked for and no line is held (rest.go · restState).
type resting interface {
	// wait returns when it is over; an error when ctx ended first.
	wait(ctx context.Context) error
	// asleep closes as it next begins.
	asleep() <-chan struct{}
}

// directSearch looks for one machine's direct line, for one session. It knows
// nothing of who holds the session or what the line is made of: the Relay's
// own (direct.go), or a session another program holds.
type directSearch struct {
	machine string
	session carriedSession
	rest    resting
	dial    DirectDial
	knock   DirectKnock
	// public says whether the public stages are tried too, asked at each look.
	public func() bool
	// network names the network this device is on; nil: not known.
	network func() string
	// took is told the line the session goes on; left, that it is off it: the line is to be closed.
	took, left func(DirectLine)
	// held is told why a look opened nothing, in the app's words, or "".
	held func(why string)
	// tell sends steps to the machine's record (direct_report.go).
	tell func(steps ...directStep)

	// every stands for each wait and look for how often the network is looked at, in tests.
	every, look time.Duration
}

// run looks for a direct line for as long as the session lives: one line at a
// time, the session moved onto it when it opens and back when it ends.
func (d *directSearch) run() {
	wait := d.every
	network := func() string {
		if d.network == nil {
			return ""
		}
		return d.network()
	}
	look := directNetworkEvery
	if d.look > 0 {
		look = d.look
	} else if wait > 0 {
		look = wait
	}
	// moved waits until the device is on another network than `on`; never, when nothing tells.
	moved := func(on string, stop <-chan struct{}) <-chan struct{} {
		out := make(chan struct{})
		if d.network == nil {
			return out
		}
		go func() {
			tick := time.NewTicker(look)
			defer tick.Stop()
			for {
				select {
				case <-tick.C:
					if network() != on {
						close(out)
						return
					}
				case <-stop:
					return
				}
			}
		}()
		return out
	}
	misses := 0
	// sleep waits before the next look, and says whether there is one. On another network, or
	// with the app back on the screen, the search starts from its beginning: not for a machine
	// that proved nothing (unproved), which only another network brings an earlier knock.
	sleep := func(within time.Duration, unproved bool) bool {
		if wait > 0 {
			within = wait
		}
		t := time.NewTimer(within)
		defer t.Stop()
		stop := make(chan struct{})
		defer close(stop)
		asleep := d.rest.asleep()
		if unproved {
			asleep = nil
		}
		select {
		case <-t.C:
		case <-moved(network(), stop):
			if !unproved {
				misses = 0
			}
		case <-asleep:
			misses = 0 // nothing is dialled at rest: the look after this waits for the waking
		case <-d.session.Done():
			return false
		}
		return !d.session.Closed()
	}
	// Every knock ends with the session.
	alive, ended := context.WithCancel(context.Background())
	defer ended()
	go func() {
		select {
		case <-d.session.Done():
			ended()
		case <-alive.Done():
		}
	}()
	for !d.session.Closed() {
		if d.rest.wait(alive) != nil {
			return
		}
		public, within := d.public(), directDialTimeout
		if public {
			within = directPublicDialTimeout
		}
		began := time.Now()
		ctx, cancel := context.WithTimeout(alive, within)
		line, err := safeDial(ctx, d.dial, d.machine, public, d.knock)
		cancel()
		if err != nil || line == nil {
			misses++
			if alive.Err() == nil {
				d.missed(began, err)
			}
			pause := directWait(misses)
			var unbound *rtcplane.UnboundError
			unproved := errors.As(err, &unbound)
			if unproved {
				pause = unboundWait(misses)
			}
			if !sleep(pause, unproved) {
				return
			}
			continue
		}
		misses = 0
		if d.session.Closed() {
			line.Close()
			return
		}
		d.took(line)
		d.session.Rehome()
		since := time.Now()
		stop := make(chan struct{})
		elsewhere, why := false, ""
		asleep, away := d.rest.asleep(), moved(network(), stop)
		sample := time.NewTimer(directSampleFirst)
		for why == "" {
			select {
			case <-sample.C:
				d.tell(lineStep("open", line, since))
				sample.Reset(directSampleEvery)
			case <-asleep:
				elsewhere, why = true, "at rest" // let go of at rest, and looked for at once on waking
			case <-line.Done():
				why = whyEnded(line)
			case <-d.session.Done():
				why = "session ended"
			case <-away:
				elsewhere, why = true, "network changed" // the line may be gone with the network: not waited for
			}
		}
		sample.Stop()
		close(stop)
		ended := lineStep("ended", line, since)
		ended.Why = why
		d.left(line)
		d.session.Rehome() // what was being read on it is asked again, through the relay
		d.tell(ended)
		if elsewhere {
			continue
		}
		if !sleep(directAfterEnd, false) {
			return
		}
	}
}
