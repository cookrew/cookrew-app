package seal2

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// WHAT IS SEALED AHEAD OF THE LINE UP (ahead.go, turns.go). The first half is the number alone, on
// times given to it; the second a whole link over the line of link_test.go.

const kb = 1000

// at is a time on a clock of the test's own.
func at(ms int) time.Time { return time.Unix(0, 0).Add(time.Duration(ms) * time.Millisecond) }

// told is an ahead that has read these speeds, on a line with this trip.
func told(trip time.Duration, speeds ...int64) *ahead {
	return &ahead{speeds: speeds, trips: []time.Duration{trip}}
}

func TestTheSpeedIsTheBytesAnsweredOverTheTime(t *testing.T) {
	// 100 KB/s, 200 ms there and back. Two of 50 KB share the line from 0: both have crossed at 1 s.
	a := &ahead{trips: []time.Duration{200 * time.Millisecond}}
	one, two := a.leaves(at(0), true), a.leaves(at(0), false)
	a.arrived(one, 50*kb, at(1200))
	a.arrived(two, 50*kb, at(1200))
	if a.speed() != 100*kb {
		t.Errorf("two that shared the line: %d a second, want %d", a.speed(), 100*kb)
	}
	// Then one after the other, a new one leaving at each answer: the trip is in no time between answers.
	a = told(200*time.Millisecond, 1, 1, 1, 1)
	one, two = a.leaves(at(0), true), a.leaves(at(500), false)
	a.arrived(one, 50*kb, at(700))
	three := a.leaves(at(700), false)
	a.arrived(two, 50*kb, at(1200))
	a.arrived(three, 50*kb, at(1700))
	if got := a.speeds[1:]; !slices.Equal(got, []int64{100 * kb, 100 * kb, 100 * kb}) {
		t.Errorf("one after the other: %v a second, want 100 KB each time", got)
	}
}

func TestASmallPostSaysNothingOfTheSpeed(t *testing.T) {
	a := told(0, 50*kb, 50*kb, 50*kb, 50*kb)
	large := a.leaves(at(0), true)
	// Small ones beside it: some overtake it in no time, some take seconds.
	for i := range 2 * aheadKept {
		small := a.leaves(at(100*i), false)
		a.arrived(small, 200, at(100*i+1+3000*(i%2)))
	}
	if !slices.Equal(a.speeds, []int64{50 * kb, 50 * kb, 50 * kb, 50 * kb}) {
		t.Errorf("small POSTs were read as a speed: %v", a.speeds)
	}
	a.arrived(large, 50*kb, at(3701))
	if a.speed() != 50*kb {
		t.Errorf("the speed is %d after them, want %d", a.speed(), 50*kb)
	}
}

func TestTheNumberIsOneSecondOfTheLineAndItsTrip(t *testing.T) {
	for _, one := range []struct {
		name string
		a    *ahead
		want int
	}{
		{"nothing said yet", &ahead{}, aheadFirst},
		{"one low reading", told(0, 5*kb), aheadFirst},
		{"one high reading", told(0, 400*kb), 400 * kb},
		{"no trip", told(0, 88*kb, 88*kb), 88 * kb},
		{"650 ms", told(650*time.Millisecond, 88*kb, 88*kb), 145_200},
		{"the least", told(0, 5*kb, 5*kb), aheadLeast},
		{"wide", told(0, 2_000*kb, 2_000*kb), aheadWide},
	} {
		if got := one.a.number(); got != one.want {
			t.Errorf("%s: %d, want %d", one.name, got, one.want)
		}
	}
}

func TestOneLateAnswerDoesNotLowerTheNumber(t *testing.T) {
	a := told(0, 500*kb, 500*kb, 500*kb, 500*kb)
	was := a.number()
	for i := 1; i <= aheadKept; i++ {
		// 100 KB that took 10 s, alone on the line.
		a.arrived(a.leaves(at(20_000*i), true), 100*kb, at(20_000*i+10_000))
		if now := a.number(); i < aheadKept && now != was || i == aheadKept && now != aheadLeast {
			t.Errorf("after %d late answers in a row the number is %d, was %d", i, now, was)
		}
	}
}

func TestTheTripIsLearntAgain(t *testing.T) {
	a := &ahead{trips: []time.Duration{200 * time.Millisecond, 200 * time.Millisecond}}
	ping := func(n, took int) { a.arrived(a.leaves(at(60_000*n), true), 60, at(60_000*n+took)) }
	want := func(when string, ms int) {
		t.Helper()
		if a.trip() != time.Duration(ms)*time.Millisecond {
			t.Errorf("%s the trip is %v, want %d ms", when, a.trip(), ms)
		}
	}
	ping(1, 200)
	ping(2, 5000)
	want("after one late ping", 200)
	for n := range tripsKept {
		ping(3+n, 650)
	}
	want("on a longer way", 650)
	ping(10, 50)
	want("on a shorter one", 50)
	// Beside another, or with an upload in it, a POST says nothing of the trip.
	a.arrived(a.leaves(at(700_000), false), 60, at(700_001))
	a.arrived(a.leaves(at(710_000), true), tripMost+1, at(710_001))
	want("after a POST beside another, and a large one,", 50)
}

func TestAHalfWaitsForMostOfTheOneBefore(t *testing.T) {
	a := told(0, 80*kb, 80*kb) // the number is 80 KB, a half of it 0.5 s of the line
	fill := func(now time.Time, backlog int) (sealed int, wait time.Duration) {
		for {
			piece, left := a.room(now, backlog+sealed)
			if piece == 0 {
				return sealed, left
			}
			if piece > a.number()/aheadPieces {
				t.Fatalf("a piece of %d of a number of %d", piece, a.number())
			}
			a.sealed(piece + 33) // what sealing adds
			sealed += piece + 33
		}
	}
	half, wait := fill(at(0), 0)
	if half > 40*kb || half < 38*kb || wait < 380*time.Millisecond || wait > 400*time.Millisecond {
		t.Fatalf("the first half is %d bytes, the next waits %v; want 40 KB and four fifths of their time, 0.4 s", half, wait)
	}
	if more, _ := fill(at(300), half); more != 0 {
		t.Errorf("%d bytes more at 0.3 s", more)
	}
	second, _ := fill(at(400), half)
	if second < 38*kb || half+second > 80*kb {
		t.Errorf("the second half is %d bytes beside %d", second, half)
	}
	// Both on the line: nothing more, however long it takes, until one is answered.
	if more, wait := fill(at(60_000), half+second); more != 0 || wait != 0 {
		t.Errorf("%d bytes past the number, or a wait of %v for them", more, wait)
	}
	a.taken(half)
	if more, _ := fill(at(60_000), second); more < 38*kb {
		t.Errorf("after an answer only %d bytes", more)
	}
	// Another half only where one fits, and then never past the number.
	late := at(120_000)
	if more, _ := fill(late, 60*kb); more != 0 {
		t.Errorf("%d bytes where a quarter of the number is free", more)
	}
	if more, _ := fill(late, 47*kb); more < 20*kb || more > 33*kb {
		t.Errorf("%d bytes beside 47 KB, the number is 80 KB", more)
	}
	// An empty line is not waited for.
	a.taken(a.out)
	if more, _ := fill(at(120_001), 0); more < 38*kb {
		t.Errorf("onto an empty line only %d bytes", more)
	}
}

// A half sealed while the line read wider is one half still: once the one before it is answered the next
// begins beside it, as far as the number goes. It was held until the line was empty, and a small request
// beside the upload waited for a second answer (one run in 200 of TestASmallBodyIsSealedAfterOneAnswer).
func TestAHalfSealedForAWiderLineIsStillOneHalf(t *testing.T) {
	trip := 650 * time.Millisecond
	a := told(trip, 56*kb, 56*kb) // the number is 92,400: two halves of 46 KB
	backlog := 0
	fill := func(now time.Time) (sealed int) {
		for {
			piece, _ := a.room(now, backlog)
			if piece == 0 {
				return sealed
			}
			a.sealed(piece + 33) // what sealing adds
			backlog, sealed = backlog+piece+33, sealed+piece+33
		}
	}
	first, second := fill(at(0)), fill(at(1000))
	if first < 45*kb || second < 45*kb || backlog > a.number() {
		t.Fatalf("two halves of %d and %d bytes, the number is %d", first, second, a.number())
	}
	// The line reads a quarter narrower: 69,300. With both halves on it nothing more is sealed.
	a.speeds = []int64{42 * kb, 42 * kb}
	if more := fill(at(2000)); more != 0 {
		t.Errorf("%d bytes more with both halves on the line", more)
	}
	a.taken(first)
	backlog -= first
	more := fill(at(2000))
	if more < 16*kb || backlog > a.number() {
		t.Errorf("%d bytes beside the one half of %d on the line: %d sealed, the number is %d", more, second, backlog, a.number())
	}
	// And the next whole half when that one is answered.
	a.taken(second)
	backlog -= second
	if next := fill(at(3000)); next < 33*kb || backlog > a.number() {
		t.Errorf("then %d bytes: %d sealed, the number is %d", next, backlog, a.number())
	}
}

func TestTheTurnsAreFairInBytes(t *testing.T) {
	var q turns
	sizes := map[uint32]int{1: 16_000, 3: 2_000} // what each has ready each time it is its turn
	waits := map[uint32]*turn{1: q.wait(1), 3: q.wait(3)}
	had := map[uint32]int{}
	for had[1]+had[3] < 320_000 {
		w := q.next()
		had[w.stream] += sizes[w.stream]
		q.done(w, sizes[w.stream])
		waits[w.stream] = q.wait(w.stream)
	}
	if had[3] < 140_000 {
		t.Errorf("the one with small pieces had %d of 320000 bytes", had[3])
	}
	// One that was away gets no credit for it, and is next.
	if q.wait(5); q.next().stream != 5 {
		t.Error("a new stream is not next")
	}
	if five := q.next(); five.from < q.now {
		t.Error("a new stream stands behind where the line is")
	}
}

// Both of a handshake's POSTs are small and alone on the line: a link starts with its trip known.
func TestTheHandshakeShowsTheTrip(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		k := Carrier{URL: func(p string) string { return "http://far.test" + p }, Do: func(r *http.Request) (*http.Response, error) {
			took := 700 * time.Millisecond
			if strings.HasSuffix(r.URL.Path, "/finish") {
				took = 650 * time.Millisecond
			}
			time.Sleep(took)
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"session":"s","accept":{}}`))}, nil
		}}
		_, bare := newFarLine(t, 0, nil)
		bare.Trips = nil
		started, err := shake(context.Background(), k, map[string]any{}, func(json.RawMessage) *Started { return bare }, "code")
		if err != nil {
			t.Fatal(err)
		}
		l := RunLink(Carrier{URL: k.URL, Do: func(*http.Request) (*http.Response, error) { return nil, errors.New("no line") }}, started, nil)
		l.mu.Lock()
		trip := l.ahead.trip()
		l.mu.Unlock()
		if trip != 650*time.Millisecond {
			t.Errorf("the trip is %v, want 650 ms", trip)
		}
		l.Conn.Close("test over")
		<-l.Done()
		synctest.Wait()
	})
}

// knows is what the link has learnt, read under its lock.
func (l *Link) knows() (speed int64, number, out int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.ahead.speed(), l.ahead.number(), l.ahead.out
}

// A session's first upload with nothing small before it, on a narrow line: no POST is cut, and the line
// is read as narrow as it is, not as wide because two POSTs that shared it were answered together.
func TestAFirstUploadReadsANarrowLineAsNarrow(t *testing.T) {
	for _, speed := range []int{22_000, 44_000, 88_000} {
		onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
			f.setSpeed(speed)
			body := bytes.Repeat([]byte{5}, 3<<19)
			for _, which := range []string{"first", "second"} {
				took := ask(t, l, "/sum", body)
				alone := time.Duration(len(body)) * time.Second / time.Duration(speed)
				if cut, _ := f.cuts(); cut != 0 || took > alone*11/10+2*far {
					t.Errorf("%d a second, the %s upload: %v where the line needs %v, %d POSTs cut", speed, which, took, alone, cut)
				}
				read, number, _ := l.knows()
				want := float64(speed) * (time.Second + 2*far).Seconds()
				if float64(read) > float64(speed)*1.3 || float64(read) < float64(speed)*0.9 || float64(number) < want*0.9 {
					t.Errorf("%d a second is read as %d, the number is %d and a second and a trip of it %.0f", speed, read, number, want)
				}
			}
		})
	}
}

// One half on the line while the other is answered: no POST is larger, and none leaves right behind another.
func TestAnUploadGoesUpInHalves(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		f.setSpeed(88_000)
		ask(t, l, "/sum", bytes.Repeat([]byte{5}, 3<<19))
		_, number, _ := l.knows()
		from := f.count()
		ask(t, l, "/sum", bytes.Repeat([]byte{6}, 3<<19))
		var last *farPost
		for _, p := range f.sent()[from:] {
			if p.size > number*11/20 {
				t.Errorf("a POST of %d bytes, the number is %d", p.size, number)
			}
			if p.size < number/4 {
				continue // what is left at the end, or an ACK
			}
			if last != nil && p.at.Sub(last.at) < 400*time.Millisecond {
				t.Errorf("two halves %v apart, each needs %v of the line", p.at.Sub(last.at), time.Duration(last.size)*time.Second/88_000)
			}
			last = p
		}
	})
}

// What a person asks for beside an upload is not behind a megabyte of it.
func TestASmallRequestBesideAnUploadIsAnsweredSoon(t *testing.T) {
	for _, one := range []struct {
		speed       int
		early, late time.Duration
	}{{22_000, 8 * time.Second, 3 * time.Second}, {44_000, 4 * time.Second, 3 * time.Second}, {88_000, 4 * time.Second, 3 * time.Second}} {
		onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
			f.setSpeed(one.speed)
			done := make(chan struct{})
			go func() { ask(t, l, "/sum", bytes.Repeat([]byte{5}, 4<<20)); close(done) }()
			time.Sleep(2 * time.Second)
			if took := ask(t, l, "/sum", []byte("{}")); took > one.early {
				t.Errorf("at %d a second, 2 s into an upload: %v", one.speed, took)
			}
			time.Sleep(20 * time.Second)
			if took := ask(t, l, "/sum", []byte("{}")); took > one.late {
				t.Errorf("at %d a second, later in it: %v", one.speed, took)
			}
			<-done
		})
	}
}

// Only DATA waits for the line. Everything else a session says goes at once, so it is on its way
// before what waits; and what waited goes, whole and in order, once there is room.
func TestOnlyDataWaitsForTheLine(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		up, down := make([]byte, 32), bytes.Repeat([]byte{1}, 32)
		var room atomic.Int64
		var near, end *Conn
		var said []Kind
		wires := make(chan []byte, 1024)
		opener := NewSession("s", down, up, ToInitiator)
		body := make(chan []byte, 1)
		end = NewConn(ConnOptions{Session: NewSession("s", down, up, ToInitiator), Send: func(wire []byte, _ uint64, _ bool) { wires <- wire }, OnStream: func(s *Stream) {
			go func() {
				_ = s.Respond(200, nil)
				_, _ = s.Write(make([]byte, 2*CreditStep)) // for a CREDIT
				got, err := io.ReadAll(s)
				if err == nil {
					body <- got
				}
			}()
		}})
		cut := func(wire []byte) []Record { records, _ := (&RecordReader{}).Push(wire); return records }
		near = NewConn(ConnOptions{Session: NewSession("s", up, down, ToResponder), Initiator: true, Ahead: func() int { return int(room.Load()) },
			Send: func(wire []byte, _ uint64, _ bool) {
				f, _ := DecodeFrame(opener.Open(cut(wire)[0]))
				said = append(said, f.Kind)
				go func() { end.Receive(cut(wire)) }()
			}})
		go func() {
			for wire := range wires {
				near.Receive(cut(wire))
			}
		}()
		s, err := near.OpenStream(HTTPKind, nil)
		if err != nil {
			t.Fatal(err)
		}
		sent := bytes.Repeat([]byte("in order "), 1000)
		go func() { _, _ = s.Write(sent); _ = s.CloseWrite() }()
		other, _ := near.OpenStream(HTTPKind, nil)
		gaveUp := make(chan error, 1)
		go func() { _, err := other.Write([]byte("never")); gaveUp <- err }()
		synctest.Wait()
		_, _ = io.ReadFull(s, make([]byte, 2*CreditStep))
		other.Abort(AbortCancel, "let go")
		synctest.Wait()
		select {
		case err := <-gaveUp:
			if err == nil {
				t.Error("DATA of a stream that was let go was written")
			}
		default:
			t.Error("a writer still waits its turn after its stream was let go")
		}
		near.mu.Lock()
		near.lastPing = near.lastPing.Add(-time.Hour)
		near.mu.Unlock()
		near.Tick(time.Now())
		time.Sleep(time.Second)
		synctest.Wait()
		for _, kind := range []Kind{KindOpen, KindAck, KindCredit, KindPing, KindAbort} {
			if !slices.Contains(said, kind) {
				t.Errorf("a frame of kind %d waited for the line", kind)
			}
		}
		if slices.Contains(said, KindData) || slices.Contains(said, KindEnd) {
			t.Error("DATA was sealed with no room for it, or an END ahead of it")
		}
		room.Store(700)
		near.Drained()
		if got := <-body; !bytes.Equal(got, sent) {
			t.Errorf("%d bytes arrived of %d, or in another order", len(got), len(sent))
		}
		synctest.Wait()
		data := len(slices.DeleteFunc(said, func(k Kind) bool { return k != KindData }))
		if data != (len(sent)+699)/700 {
			t.Errorf("%d DATA frames; the stream that was let go sends none", data)
		}
		near.Close("test over")
		end.Close("test over")
		close(wires)
	})
}

// POSTs that fail, are lost or run out of their time go again, and what they carried is counted once: when
// all is answered nothing stands in the way of the next.
func TestAPostThatGoesAgainLeavesTheNumberFree(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		f.setSpeed(44_000)
		f.setWay(func(n int) (time.Duration, int) {
			if n%4 == 1 && n < 30 {
				return far, []int{-1, 502, 409}[n/4%3]
			}
			return far, 0
		})
		ask(t, l, "/sum", bytes.Repeat([]byte{5}, 1<<20))
		// And one that ends the wait of the POSTs on the line, and sends them again.
		done := make(chan struct{})
		go func() { ask(t, l, "/sum", bytes.Repeat([]byte{6}, 1<<20)); close(done) }()
		time.Sleep(5 * time.Second)
		l.Rehome()
		<-done
		time.Sleep(5 * time.Second)
		if _, _, out := l.knows(); out != 0 {
			t.Errorf("%d bytes still counted as on the line", out)
		}
		took, alone := ask(t, l, "/sum", bytes.Repeat([]byte{7}, 1<<20)), time.Duration(1<<20)*time.Second/44_000
		if took > alone*11/10+2*far {
			t.Errorf("the next upload took %v where the line needs %v", took, alone)
		}
	})
}

// A line that turns narrow under an upload: a megabyte is on it already, its POST runs out of its time and
// goes again in smaller ones (link.go · ranOut). All of it arrives, and the number follows the line.
func TestALineThatNarrowsUnderAnUpload(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		f.setSpeed(2_000_000)
		done := make(chan struct{})
		go func() { ask(t, l, "/sum", bytes.Repeat([]byte{5}, 12<<20)); close(done) }()
		time.Sleep(4 * time.Second)
		if _, number, _ := l.knows(); number != aheadWide {
			t.Errorf("on the wide line the number is %d", number)
		}
		f.setSpeed(22_000)
		time.Sleep(3 * time.Minute)
		cut, _ := f.cuts()
		if cut == 0 {
			t.Error("no POST was cut")
		}
		if read, _, _ := l.knows(); read > 30_000 || read < 18_000 {
			t.Errorf("22 KB/s is read as %d a second", read)
		}
		if took := ask(t, l, "/sum", []byte("{}")); took > 4*time.Second {
			t.Errorf("a small request then took %v", took)
		}
		// And wide again: at the next upload at the latest it is read as that.
		f.setSpeed(2_000_000)
		<-done
		ask(t, l, "/sum", bytes.Repeat([]byte{6}, 4<<20))
		if _, number, _ := l.knows(); number != aheadWide {
			t.Errorf("on the wide line again the number is %d", number)
		}
		// What was cut and went again in other POSTs is counted once.
		time.Sleep(5 * time.Second)
		if _, _, out := l.knows(); out != 0 {
			t.Errorf("%d bytes still counted as on the line", out)
		}
	})
}

// On a wide line a session pays for its first upload at most: the second takes the POSTs it always took.
func TestTheSecondUploadOverAWideLineIsAsItWas(t *testing.T) {
	onFarLine(t, 100*time.Millisecond, func(t *testing.T, f *farLine, l *Link) {
		f.setSpeed(2_000_000)
		body := bytes.Repeat([]byte{5}, 3<<19)
		first, before := ask(t, l, "/sum", body), f.count()
		second, posts := ask(t, l, "/sum", body), f.count()-before
		if first > 1500*time.Millisecond || second > 1200*time.Millisecond || posts > 5 {
			t.Errorf("the first %v, the second %v in %d POSTs; they were 1.19 s in 5", first, second, posts)
		}
	})
}

// A POST that was lost and goes again is timed from when it went again: what its first try waited is no trip.
func TestALostPostIsNotALongWay(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		f.setWay(func(n int) (time.Duration, int) {
			if n%2 == 0 {
				return 5 * time.Second, -1
			}
			return far, 0
		})
		for range 2 * tripsKept {
			ask(t, l, "/small", nil)
			time.Sleep(30 * time.Second)
		}
		l.mu.Lock()
		defer l.mu.Unlock()
		if got := l.ahead.trip(); got > 2*far+time.Millisecond {
			t.Errorf("the trip is %v, want %v", got, 2*far)
		}
	})
}

// Answers that come together say a wide line, however long the way: no size of a reading turns into a small number.
func TestAnswersThatComeTogetherReadAsWide(t *testing.T) {
	for _, trip := range []time.Duration{0, 650 * time.Millisecond, 5 * time.Second, time.Minute} {
		a := &ahead{trips: []time.Duration{trip}}
		one, two := a.leaves(at(0), true), a.leaves(at(0), false)
		back := at(0).Add(trip)
		a.arrived(one, upBatch, back)
		a.arrived(two, upBatch, back)
		if a.number() != aheadWide {
			t.Errorf("with a trip of %v: %d at %d a second, want %d", trip, a.number(), a.speed(), aheadWide)
		}
	}
}

// Nor does one that took hours (a machine that slept) leave a speed of nothing to divide by.
func TestAReadingOverHoursIsStillASpeed(t *testing.T) {
	a := &ahead{}
	for i := range aheadKept {
		a.arrived(a.leaves(at(0), true), aheadFirst, at(0).Add(time.Duration(100+i)*time.Hour))
	}
	if a.number() != aheadLeast {
		t.Errorf("the number is %d, want %d", a.number(), aheadLeast)
	}
	a.sealed(aheadLeast)
	a.fills = 1
	if piece, wait := a.room(at(0), 0); piece == 0 && wait == 0 {
		t.Error("nothing may be sealed, and no wait ends that")
	}
}

// The wait for what the first two halves say ends with their answers, not with an empty line: small requests one
// upon another say nothing of the speed and may never leave it empty.
func TestSmallRequestsDoNotHoldBackABody(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		f.setSpeed(200_000)
		var wg sync.WaitGroup
		var worst atomic.Int64
		headers := map[string]string{"x-long": strings.Repeat("h", 2000)}
		// One every 100 ms, each on the line for 650: about 400 KB in all. One in four has a body.
		for n := range 200 {
			var body []byte
			if n%4 == 0 {
				body = []byte("{}")
			}
			wg.Go(func() {
				from := time.Now()
				res, err := l.Conn.Fetch(context.Background(), "POST", "/sum", headers, body)
				if err != nil {
					t.Error(err)
					return
				}
				_, _ = io.ReadAll(res.Body)
				if took := int64(time.Since(from)); took > worst.Load() {
					worst.Store(took)
				}
			})
			time.Sleep(100 * time.Millisecond)
			if _, _, out := l.knows(); n > 0 && out == 0 {
				t.Fatalf("the line was empty after request %d", n)
			}
		}
		wg.Wait()
		l.mu.Lock()
		defer l.mu.Unlock()
		if len(l.ahead.speeds) != 0 {
			t.Errorf("the small requests were read as a speed: %v", l.ahead.speeds)
		}
		if took := time.Duration(worst.Load()); took > 2*time.Second {
			t.Errorf("the slowest of them took %v", took)
		}
	})
}

// A writer that waited while its session ended is told at once: it does not go round again.
func TestAWriterIsToldThatItsSessionEnded(t *testing.T) {
	c := NewConn(ConnOptions{Session: NewSession("s", make([]byte, 32), make([]byte, 32), ToResponder), Initiator: true,
		Send: func([]byte, uint64, bool) {}, Ahead: func() int { return 0 }})
	s, err := c.OpenStream(HTTPKind, nil)
	if err != nil {
		t.Fatal(err)
	}
	told := make(chan error, 1)
	go func() { _, err := s.Write([]byte("waits")); told <- err }()
	time.Sleep(20 * time.Millisecond)
	// As close() does first: the session has ended, its streams have not been failed yet.
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	c.Drained()
	select {
	case err := <-told:
		if err == nil {
			t.Error("written, with the session over")
		}
	case <-time.After(5 * time.Second):
		t.Error("the writer goes round and round")
		s.fail(&StreamError{Code: AbortEnded, Reason: "test over"})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sendCredit != StreamWindow {
		t.Errorf("credit %d, nothing was sent of %d", s.sendCredit, StreamWindow)
	}
}

// Whenever in the course of a half a small request comes, right after it is full too, its DATA is sealed after one
// answer at most, with the upload still on the line.
func TestASmallBodyIsSealedAfterOneAnswer(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		f.setSpeed(44_000)
		ask(t, l, "/sum", bytes.Repeat([]byte{5}, 1<<20))
		done := make(chan struct{})
		go func() { ask(t, l, "/sum", bytes.Repeat([]byte{6}, 8<<20)); close(done) }()
		time.Sleep(10 * time.Second)
		answers := func() (n int) {
			f.mu.Lock()
			defer f.mu.Unlock()
			for _, p := range f.posts {
				if p.status != 0 && p.size > tripMost {
					n++
				}
			}
			return n
		}
		full := 0
		for i := range 60 {
			time.Sleep(time.Duration(1030+i*17) * time.Millisecond)
			l.mu.Lock()
			if l.ahead.half-l.ahead.filled < aheadPieces*pieceSpare {
				full++
			}
			l.mu.Unlock()
			s, err := l.Conn.OpenStream(HTTPKind, Fields{{":method", "POST"}, {":path", "/sum"}})
			if err != nil {
				t.Fatal(err)
			}
			before := answers()
			if _, err := s.Write([]byte("{}")); err != nil {
				t.Fatal(err)
			}
			waited := answers() - before
			if _, _, out := l.knows(); waited > 1 || out < 10_000 {
				t.Errorf("request %d waited for %d answers, %d bytes on the line", i, waited, out)
			}
			s.Abort(AbortCancel, "seen")
		}
		if full < 10 {
			t.Errorf("only %d of them came on a full half", full)
		}
		<-done
	})
}
