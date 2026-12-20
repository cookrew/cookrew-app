package rtcplane

import (
	"sort"
	"time"
)

// The link's own questions to the Mac (rtc-link.ts): the heartbeat, the probe
// of a link in doubt, and the round trip sampled before a public link is used.

func (b *Bridge) ping(at float64) error { return b.send(Frame{T: TPing, At: at}) }

// beat is the heartbeat: a ping every Ping; a Mac that has said nothing for Dead is gone.
func (b *Bridge) beat() {
	tick := time.NewTicker(b.t.Ping)
	defer tick.Stop()
	last := time.Now()
	for {
		select {
		case <-b.done:
			return
		case now := <-tick.C:
			b.mu.Lock()
			// A phone that suspended the app ran no timers at all; that gap is not the Mac's silence.
			if now.Sub(last) > 2*b.t.Ping {
				b.heard = now
			}
			last = now
			silent := now.Sub(b.heard) > b.t.Dead
			b.mu.Unlock()
			if silent {
				b.shut("silent")
				return
			}
			_ = b.ping(float64(now.UnixMilli()))
		}
	}
}

// Probe asks whether the Mac is there: true on the first thing heard within
// Check; false, and the link closed with reason, when nothing is. For an app
// coming back to the front, or a request in doubt: a link that died while the
// phone slept would otherwise hold every request until the heartbeat noticed.
// One question at a time: asked again while waiting, it is the same answer.
func (b *Bridge) Probe(reason string) bool {
	b.mu.Lock()
	if b.err != nil {
		b.mu.Unlock()
		return false
	}
	asked := b.asking
	if asked == nil {
		asked = &probe{settled: make(chan struct{})}
		askedAt := time.Now()
		var verdict func()
		verdict = func() {
			b.mu.Lock()
			if b.asking != asked {
				b.mu.Unlock()
				return
			}
			// The ping waits behind whatever was queued before it (a file going
			// up), so a send buffer still draining is not silence, up to Dead.
			if b.ch.Buffered() > 0 && time.Since(askedAt) < b.t.Dead {
				asked.timer = time.AfterFunc(b.t.Check, verdict)
				b.mu.Unlock()
				return
			}
			b.mu.Unlock()
			b.shut(reason)
		}
		asked.timer = time.AfterFunc(b.t.Check, verdict)
		b.asking = asked
	}
	b.mu.Unlock()
	_ = b.ping(float64(time.Now().UnixMilli()))
	<-asked.settled
	return asked.alive
}

// SampleRTT is the link's own round trip: count pings gap apart, each waited
// for up to Check, and the median of the pongs that came; false for none. It
// measures and never closes the link (path/link-health.ts asks two, 250 ms
// apart, of a direct:stun or turn link before it carries anything).
func (b *Bridge) SampleRTT(count int, gap time.Duration) (time.Duration, bool) {
	var got []time.Duration
	for i := 0; i < count; i++ {
		if i > 0 {
			select {
			case <-b.done:
			case <-time.After(gap):
			}
		}
		if b.Err() != nil {
			break
		}
		if rtt, ok := b.pingOnce(); ok {
			got = append(got, rtt)
		}
	}
	if len(got) == 0 {
		return 0, false
	}
	sort.Slice(got, func(i, j int) bool { return got[i] < got[j] })
	return got[len(got)/2], true
}

func (b *Bridge) pingOnce() (time.Duration, bool) {
	waiting := make(chan time.Duration, 1)
	b.mu.Lock()
	at := float64(time.Now().UnixMilli())
	for b.pongs[at] != nil {
		at++
	}
	b.pongs[at] = waiting
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.pongs, at)
		b.mu.Unlock()
	}()
	if b.ping(at) != nil {
		return 0, false
	}
	timer := time.NewTimer(b.t.Check)
	defer timer.Stop()
	select {
	case rtt := <-waiting:
		return rtt, true
	case <-timer.C:
	case <-b.done:
	}
	return 0, false
}
