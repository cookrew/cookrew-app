package app

import (
	"context"
	"time"
)

// THE PHONE'S BLACK BOX (phone-beacon.ts · startPhoneBeacon). A phone's page reports its
// vitals to its machine every 3 s — the last line before the browser kills the page is the
// only profile of the dying page anyone can take. One send at a time (in-flight.ts ·
// skipWhileOut): a turn whose last send is unanswered is skipped, for at most 30 s.

const (
	beaconEvery    = 3 * time.Second
	relayAnswerFor = 30 * time.Second // in-flight.ts · RELAY_ANSWER_MS
)

// skipWhileOut is in-flight.ts · skipWhileOut: run(task) starts the task unless the last is
// still out (and not past hold); a failure counts as an answer.
type skipWhileOut struct {
	now       func() time.Time
	hold      time.Duration
	heldUntil time.Time
	update    func(func())
}

func (k *skipWhileOut) run(task func() error) bool {
	at := k.now()
	if at.Before(k.heldUntil) {
		return false
	}
	mine := at.Add(k.hold)
	k.heldUntil = mine
	go func() {
		task()
		k.update(func() {
			if k.heldUntil.Equal(mine) {
				k.heldUntil = time.Time{}
			}
		})
	}()
	return true
}

// beaconSource is a source that takes the page's vitals (source.Remote).
type beaconSource interface {
	Beacon(ctx context.Context, vitals any) error
}

// RunBeacon sends vitals() from now on, every 3 s, while ctx lives (a phone's page only).
func (s *Store) RunBeacon(ctx context.Context, vitals func() map[string]any) {
	b, ok := s.src.(beaconSource)
	if !ok || !s.PhonePage {
		return
	}
	k := &skipWhileOut{now: time.Now, hold: relayAnswerFor, update: s.update}
	send := func() {
		v := vitals()
		k.run(func() error {
			c, cancel := context.WithTimeout(ctx, relayAnswerFor)
			defer cancel()
			return b.Beacon(c, v)
		})
	}
	s.update(send)
	go func() {
		t := time.NewTicker(beaconEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.update(send)
			}
		}
	}()
}
