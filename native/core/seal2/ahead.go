package seal2

import (
	"slices"
	"time"
)

// HOW MUCH THIS END SEALS AHEAD OF ITS LINE UP. A session is one ordered line of records: what is
// sealed cannot be overtaken. A stream may have a megabyte sealed ahead of its reader, so on a line
// of 22 KB/s a small request beside an upload waited 69 s (measured 2026-12-28).
//
// DATA is sealed only while what is sealed and not yet taken by the far end is under a number, and
// waits unsealed past it; the streams take turns (turns.go). Every other frame goes at once. The
// number is what the line carries in aheadFor and the way there and back. It goes up in halves, one
// on the line while the other is answered. A line that carries a whole POST in that time is wide:
// nothing is held back there, as before there was a number.
//
// What decides is bytes answered and time, never what is sealed.
const (
	// The first number, before the line has said anything: it leaves as two POSTs.
	aheadFirst = 128 * 1024
	aheadLeast = 16 * 1024
	aheadWide  = upBatch
	aheadFor   = 1 * time.Second
	// A piece of DATA is this part of the number: how long a stream's turn is. Four fill a POST, with
	// pieceSpare in each for what a record adds, and for the OPEN or ACK that rides along.
	aheadPieces = 8
	pieceSpare  = 128
	// The speed is the best of this many readings, so that no one late answer lowers it, and nothing
	// under aheadSure of them does.
	aheadKept = 4
	aheadSure = 2
	// A POST this small, alone on the line, says how long the way there and back is, and nothing of the
	// speed. The trip is the shortest of the last tripsKept: a session may move to a longer way.
	tripMost  = 4 * 1024
	tripsKept = 3
)

// ahead is what the answers to POSTs have said of the line. Under Link.mu.
type ahead struct {
	speeds []int64         // bytes a second, the last aheadKept readings
	trips  []time.Duration // the last tripsKept trips, the handshake's POSTs the first of them

	answered int64     // every byte answered
	since    time.Time // the last answer, or when a POST went onto an empty line
	fresh    bool      // since is that POST: the trip is in what is counted from it

	out    int       // bytes of requests sealed and not answered
	owed   int       // of those, how many are to be answered before the first two halves have said all they will
	fills  int       // halves begun since the line was last empty
	half   int       // the size of the last of them
	filled int       // its bytes sealed so far
	begun  time.Time // when it was
}

// reading is what a POST is judged by, taken as it leaves.
type reading struct {
	answered    int64
	since, sent time.Time
	fresh       bool
	alone       bool
}

func (a *ahead) speed() int64 {
	if len(a.speeds) == 0 {
		return 0
	}
	return slices.Max(a.speeds)
}

// trip is the way there and back; 0 before anything has shown it.
func (a *ahead) trip() time.Duration {
	if len(a.trips) == 0 {
		return 0
	}
	return slices.Min(a.trips)
}

func (a *ahead) number() int {
	speed := a.speed()
	if speed >= aheadWide { // wide by its first second: such a speed times a long trip is past an int64
		return aheadWide
	}
	n := int(min(aheadWide, speed*int64(aheadFor+a.trip())/int64(time.Second)))
	if len(a.speeds) < aheadSure {
		return max(n, aheadFirst)
	}
	return max(n, aheadLeast)
}

// leaves is a POST going onto the line, alone or beside others not answered.
func (a *ahead) leaves(now time.Time, alone bool) reading {
	if alone {
		a.since, a.fresh = now, true
	}
	return reading{answered: a.answered, since: a.since, sent: now, fresh: a.fresh, alone: alone}
}

// arrived is that POST's answer: all that was answered since it left, over the time since the last
// answer before it left. Where the line was empty then, that is the time since it was not, less the
// trip.
func (a *ahead) arrived(r reading, size int, now time.Time) {
	if r.alone && size <= tripMost {
		a.trips = lastOf(tripsKept, append(a.trips, now.Sub(r.sent)))
	}
	a.answered += int64(size)
	bytes, took := a.answered-r.answered, now.Sub(r.since)
	if r.fresh {
		took -= a.trip()
	}
	a.since, a.fresh = now, false
	// A small POST may overtake a large one, and a late one may have been held up by anything else.
	if bytes*4 < int64(min(a.number(), aheadFirst)) {
		return
	}
	// Never 0, which is no speed to wait by: a machine that slept may have taken hours.
	speed := max(1, bytes*int64(time.Second)/int64(max(took, time.Millisecond)))
	a.speeds = lastOf(aheadKept, append(a.speeds, speed))
}

func lastOf[T any](n int, of []T) []T { return of[max(0, len(of)-n):] }

// sealed and taken keep count of what requests have on the line or waiting for it.
func (a *ahead) sealed(size int) { a.out += size; a.filled += size }

func (a *ahead) taken(size int) {
	a.out -= size
	heard := a.owed > 0 && a.owed <= size
	a.owed = max(0, a.owed-size)
	if heard || a.out <= 0 {
		a.fills, a.half, a.filled = 0, 0, 0
	}
}

// room is the most of a stream's data to seal now, with backlog bytes sealed and not answered. 0:
// none before the next answer, or, where wait is not 0, before that.
func (a *ahead) room(now time.Time, backlog int) (piece int, wait time.Duration) {
	n := a.number()
	if n == aheadWide {
		a.fills, a.half, a.filled, a.begun = 1, 0, 0, now
		return DataMax, 0
	}
	piece = n/aheadPieces - pieceSpare
	// The last piece of a half is what is left of it; under so little it is full.
	if a.half-a.filled < aheadPieces*pieceSpare {
		// Another half. The first two go together, and what their answers say is waited for: until as
		// much is answered as was on the line then, reading or not. An empty line may never come.
		if len(a.speeds) < aheadSure && a.fills >= 2 {
			if a.owed == 0 {
				a.owed = a.out
			}
			return 0, 0
		}
		a.owed = 0
		// Not while more than one half is out. The one that is out may be of a wider reading: measured by
		// the number as it is now, it stood in the way until the line was empty, a trip of it idle, each time
		// the reading fell by a fifth. What goes beside it is cut to the number below.
		if backlog > max(n/2, a.half)+piece {
			return 0, 0
		}
		// Two that left together would share the line, be answered together, and leave it idle for a
		// trip: the next waits for most of this one's time on it.
		if a.fills > 0 && len(a.speeds) > 0 {
			if left := a.begun.Add(time.Duration(int64(a.filled) * int64(time.Second) / a.speed() * 4 / 5)).Sub(now); left > 0 {
				return 0, left
			}
		}
		a.fills, a.half, a.filled, a.begun = a.fills+1, n/2, 0, now
	}
	piece = min(piece, a.half-a.filled-pieceSpare)
	if backlog+piece > n {
		a.half = a.filled // full with what the line has room for
		return 0, 0
	}
	return piece, 0
}

// post is the most a POST carries of what somebody waits for.
func (a *ahead) post() int {
	if n := a.number(); n < aheadWide {
		return n / 2
	}
	return upBatch
}
