package seal2

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"io"
	mathrand "math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// THE CARRIER'S UP SIDE OVER A FAR LINE (link.go · flush), on a clock of the
// test's own (synctest): the times below are the line's alone, exact on every
// machine. The far end is a real responder with its real inbox, answering a POST
// as the Mac does (seal2-live.ts · up): 400, 409 or 204.

// farPost is one POST the link put on the line.
type farPost struct {
	first, last uint64
	size        int
	at          time.Time
	status      int // 0 while it is not answered
}

type farLine struct {
	oneWay time.Duration
	far    *Conn
	down   chan []byte

	// All below is shared with the link's own goroutines while one is on the line: under mu, and a
	// test reads and sets it through the methods (setSpeed, setWay, sent, took, cuts, peak, count).
	mu sync.Mutex
	// way is how long POST n takes to arrive, and what becomes of it: 0 to be taken by the far end,
	// or the status the line answers in its place (-1: lost, no answer at all). Nil: oneWay, taken.
	way func(n int) (time.Duration, int)
	// speed is what the line carries, in bytes a second, every POST on it sharing; 0 is no bound. A body
	// that is cut has spent what crossed of it, and none of it reached the far end.
	speed int
	due   time.Time
	cut   int // POSTs cut while they crossed, and what they spent
	cutB  int

	posts   []*farPost
	arrived []uint64 // the first record of each POST, in the order the far end took them
	open    int
	bytes   int
	most    int // POSTs, then bytes, on the line at once at the most
	mostB   int
}

func newFarLine(t *testing.T, oneWay time.Duration, onStream func(*Stream)) (*farLine, *Started) {
	t.Helper()
	up, down := make([]byte, 32), make([]byte, 32)
	rand.Read(up)
	rand.Read(down)
	f := &farLine{oneWay: oneWay, down: make(chan []byte, 1<<16)}
	f.far = NewConn(ConnOptions{Session: NewSession("s-test", down, up, ToInitiator), OnStream: onStream,
		Send: func(wire []byte, _ uint64, _ bool) {
			time.AfterFunc(oneWay, func() { f.down <- wire })
		}})
	// No handshake crosses this line: these are the times one's two POSTs would have taken.
	return f, &Started{Session: NewSession("s-test", up, down, ToResponder), Trips: []time.Duration{2 * oneWay, 2 * oneWay}}
}

func (f *farLine) carrier() Carrier {
	return Carrier{URL: func(p string) string { return "http://far.test" + p }, Do: f.do, RetryEvery: 100 * time.Millisecond}
}

func pause(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

func (f *farLine) do(req *http.Request) (*http.Response, error) {
	ctx := req.Context()
	if strings.HasPrefix(req.URL.Path, "/~seal/down") {
		return &http.Response{StatusCode: 200, Body: &farDown{ctx: ctx, from: f.down}}, nil
	}
	body, _ := io.ReadAll(req.Body)
	records, err := (&RecordReader{}).Push(body)
	if err != nil || len(records) == 0 {
		return nil, errors.New("a POST of no whole records")
	}
	f.mu.Lock()
	n := len(f.posts)
	post := &farPost{first: records[0].Seq, last: records[len(records)-1].Seq, size: len(body), at: time.Now()}
	f.posts = append(f.posts, post)
	f.open++
	f.bytes += len(body)
	f.most, f.mostB = max(f.most, f.open), max(f.mostB, f.bytes)
	way := f.way
	f.mu.Unlock()
	defer func() {
		f.mu.Lock()
		f.open--
		f.bytes -= len(body)
		f.mu.Unlock()
	}()
	wait, instead := f.oneWay, 0
	if way != nil {
		wait, instead = way(n)
	}
	if err := f.cross(ctx, len(body)); err != nil {
		return nil, err
	}
	if err := pause(ctx, wait); err != nil {
		return nil, err
	}
	status := instead
	// A POST whose answer is lost may still have arrived: an odd one lost did.
	if instead == 0 || instead == -1 && n%2 == 1 {
		f.mu.Lock()
		f.arrived = append(f.arrived, post.first)
		f.mu.Unlock()
		answers := f.far.Receive(records)
		if instead == 0 {
			status = 204
			if slices.Contains(answers, Forged) {
				status = 400
			} else if slices.Contains(answers, Ahead) {
				status = 409
			}
		}
	}
	if err := pause(ctx, f.oneWay); err != nil {
		return nil, err
	}
	if status == -1 {
		return nil, errors.New("the line dropped it")
	}
	f.mu.Lock()
	post.status = status
	f.mu.Unlock()
	return &http.Response{StatusCode: status, Body: http.NoBody}, nil
}

// cross is a body's way over a narrow line, a piece at a time beside the others on it.
func (f *farLine) cross(ctx context.Context, size int) error {
	const piece = 4096
	for at := 0; at < size; at += piece {
		f.mu.Lock()
		if f.speed <= 0 {
			f.mu.Unlock()
			return nil
		}
		if now := time.Now(); f.due.Before(now) {
			f.due = now
		}
		f.due = f.due.Add(time.Duration(min(piece, size-at)) * time.Second / time.Duration(f.speed))
		wait := time.Until(f.due)
		f.mu.Unlock()
		if err := pause(ctx, wait); err != nil {
			f.mu.Lock()
			f.cut++
			f.cutB += at
			f.mu.Unlock()
			return err
		}
	}
	return nil
}

// farDown is the one long answer: whatever the far end has sent, in order.
type farDown struct {
	ctx  context.Context
	from chan []byte
	left []byte
}

func (d *farDown) Read(p []byte) (int, error) {
	if len(d.left) == 0 {
		select {
		case <-d.ctx.Done():
			return 0, d.ctx.Err()
		case d.left = <-d.from:
		}
	}
	n := copy(p, d.left)
	d.left = d.left[n:]
	return n, nil
}
func (d *farDown) Close() error { return nil }

// answering serves every stream: its body read whole, then a small answer; /download answers for
// some seconds, a piece every 10 ms, as a live picture does; /sum answers the body's hash.
func answering(s *Stream) {
	go func() {
		path := ""
		for _, field := range s.Fields {
			if field.Name == ":path" {
				path = field.Value
			}
		}
		if path == "/download" {
			_ = s.Respond(200, nil)
			for range 250 {
				if _, err := s.Write(make([]byte, 16*1024)); err != nil {
					return
				}
				time.Sleep(10 * time.Millisecond)
			}
			_ = s.CloseWrite()
			return
		}
		body, err := io.ReadAll(s)
		if err != nil {
			return
		}
		_ = s.Respond(200, nil)
		sum := sha256.Sum256(body)
		_, _ = s.Write(sum[:])
		_ = s.CloseWrite()
	}()
}

func ask(t *testing.T, l *Link, path string, body []byte) time.Duration {
	t.Helper()
	from := time.Now()
	method := "GET"
	if body != nil {
		method = "POST"
	}
	res, err := l.Conn.Fetch(context.Background(), method, path, nil, body)
	if err != nil {
		t.Errorf("%s: %v", path, err)
		return 0
	}
	got, err := io.ReadAll(res.Body)
	if err != nil {
		t.Errorf("%s: %v", path, err)
	}
	if want := sha256.Sum256(body); path != "/download" && !bytes.Equal(got, want[:]) {
		t.Errorf("%s: the far end read another body than the one sent (%d bytes)", path, len(body))
	}
	return time.Since(from)
}

// onFarLine runs what in a bubble of its own clock, with a link over the line.
func onFarLine(t *testing.T, oneWay time.Duration, what func(t *testing.T, f *farLine, l *Link)) {
	synctest.Test(t, func(t *testing.T) {
		f, started := newFarLine(t, oneWay, answering)
		l := RunLink(f.carrier(), started, nil)
		what(t, f, l)
		l.Close()
		<-l.Done()
		f.far.Close("test over")
	})
}

func (f *farLine) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.posts)
}

// setSpeed and setWay change the line under a link that may be on it.
func (f *farLine) setSpeed(bytesASecond int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.speed = bytesASecond
}

func (f *farLine) setWay(way func(n int) (time.Duration, int)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.way = way
}

// sent is the POSTs so far as they stand, each a copy: the line goes on writing its own.
func (f *farLine) sent() []*farPost {
	f.mu.Lock()
	defer f.mu.Unlock()
	posts := make([]*farPost, len(f.posts))
	for i, p := range f.posts {
		c := *p
		posts[i] = &c
	}
	return posts
}

// took is the first record of each POST the far end took, in that order.
func (f *farLine) took() []uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.arrived)
}

// cuts is the POSTs cut while they crossed, and the bytes they spent.
func (f *farLine) cuts() (posts, spent int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.cut, f.cutB
}

// peak is the most POSTs, and the most bytes, that were on the line at once.
func (f *farLine) peak() (posts, size int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.most, f.mostB
}

// far is a phone-to-machine-and-back of 650 ms, as the relay was measured (0634e0df0).
const far = 325 * time.Millisecond

// One round trip and the two gathers of a request and its end: what a sealed request may take.
const oneRoundTrip = 2*far + 2*upGather

// What is sealed while a POST is on the line leaves at once, in a POST of its own.
// With one POST at a time (until 2026-12-27) these took, on this same line:
// requests 50 ms apart 654, 1254, 1204, 1154, 1104, 1054, 1004, 954 ms; a press while
// a picture streams down 778 to 1288 ms, by what was left of the POST ahead of it.
func TestARequestDoesNotWaitForThePostOnTheLine(t *testing.T) {
	apart := func(t *testing.T, l *Link, n int, by time.Duration) {
		var wg sync.WaitGroup
		for i := range n {
			wg.Go(func() {
				time.Sleep(time.Duration(i) * by)
				if took := ask(t, l, "/small", nil); took > oneRoundTrip {
					t.Errorf("request %d took %v, one round trip is %v", i, took, oneRoundTrip)
				}
			})
		}
		wg.Wait()
	}
	t.Run("requests 50 ms apart", func(t *testing.T) {
		onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) { apart(t, l, upInFlight, 50*time.Millisecond) })
	})
	t.Run("a press while a picture streams down", func(t *testing.T) {
		onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
			var wg sync.WaitGroup
			wg.Go(func() { ask(t, l, "/download", nil) })
			time.Sleep(time.Second)
			apart(t, l, 6, 170*time.Millisecond)
			wg.Wait()
		})
	})
}

// More POSTs at once are not more POSTs: what is sealed together leaves together, and
// what nobody waits for (ACK, CREDIT, PING) opens none beside another.
func TestTheLineUpCostsNoMorePostsThanItNeeds(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		var wg sync.WaitGroup
		for range 8 {
			wg.Go(func() { ask(t, l, "/small", nil) })
		}
		wg.Wait()
		if n := f.count(); n > 2 { // the requests, and the ACK of the answers
			t.Errorf("eight requests at once took %d POSTs", n)
		}
		time.Sleep(5 * time.Second)
		before := f.count()
		took := ask(t, l, "/download", nil)
		// An ACK every 20 ms and a CREDIT every 64 KB while it streams, about one POST a round trip.
		if posts, trips := f.count()-before, int(took/(2*far)); posts > trips+2 {
			t.Errorf("a download of %d round trips took %d POSTs", trips, posts)
		}
	})
}

func TestTheLineUpHoldsWhatTheRelayAndTheInboxTake(t *testing.T) {
	t.Run("bytes and POSTs at once", func(t *testing.T) {
		onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
			var wg sync.WaitGroup
			for i := range 12 {
				wg.Go(func() { ask(t, l, "/sum", bytes.Repeat([]byte{byte(i)}, 700_000+i)) })
			}
			wg.Wait()
			if posts, size := f.peak(); size > upBytesInFlight || size <= upBytesInFlight/2 || posts > upInFlight {
				t.Errorf("%d bytes in %d POSTs on the line at once", size, posts)
			}
		})
	})
	t.Run("the span, from the oldest record not answered", func(t *testing.T) {
		onFarLine(t, 5*time.Millisecond, func(t *testing.T, f *farLine, l *Link) {
			const held = 15 * time.Second
			f.setWay(func(n int) (time.Duration, int) {
				if n == 0 {
					return held, 0
				}
				return 5 * time.Millisecond, 0
			})
			var body bytes.Buffer
			r, w := io.Pipe()
			go func() {
				for i := range 2000 { // a record each
					piece := []byte{byte(i), byte(i >> 8), 7}
					body.Write(piece)
					_, _ = w.Write(piece)
					time.Sleep(time.Millisecond)
				}
				w.Close()
			}()
			from := time.Now()
			res, err := l.Conn.FetchFrom(context.Background(), "POST", "/sum", nil, r)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := io.ReadAll(res.Body)
			if want := sha256.Sum256(body.Bytes()); !bytes.Equal(got, want[:]) {
				t.Error("the body did not arrive as it was sent")
			}
			var reached uint64
			for _, p := range f.sent() {
				if p.at.Sub(from) < held {
					reached = max(reached, p.last)
				}
				if p.status == http.StatusConflict {
					t.Errorf("records %d to %d were ahead of the inbox", p.first, p.last)
				}
			}
			if reached != upSeqSpan-1 {
				t.Errorf("reached record %d behind a POST not answered, want %d", reached, upSeqSpan-1)
			}
		})
	})
}

// Whatever the line does to the POSTs (late, out of order, refused for now, lost
// before or after they arrived), each goes again as the same bytes and every body
// is read once, whole and in order.
func TestPostsLateLostAndOutOfOrderLoseNothing(t *testing.T) {
	overtook, again := 0, 0
	for seed := range uint64(40) {
		onFarLine(t, 20*time.Millisecond, func(t *testing.T, f *farLine, l *Link) {
			dice := mathrand.New(mathrand.NewPCG(seed, 1))
			f.setWay(func(int) (time.Duration, int) {
				f.mu.Lock()
				defer f.mu.Unlock()
				status := 0
				if roll := dice.IntN(100); roll < 25 {
					status = []int{-1, 409, 502, 503}[roll%4]
				}
				return time.Duration(dice.IntN(400)) * time.Millisecond, status
			})
			var wg sync.WaitGroup
			for i := range 30 {
				f.mu.Lock() // the line rolls these dice too, for each POST
				size, wait := dice.IntN(20_000), time.Duration(dice.IntN(3000))*time.Millisecond
				f.mu.Unlock()
				if i%10 == 0 {
					size = 900_000
				}
				wg.Go(func() {
					time.Sleep(wait)
					ask(t, l, "/sum", bytes.Repeat([]byte{byte(i)}, size))
				})
			}
			wg.Wait()
			sent := map[uint64]*farPost{}
			for _, p := range f.sent() {
				if was := sent[p.first]; was != nil {
					again++
					if was.last != p.last || was.size != p.size {
						t.Errorf("seed %d: record %d went again in another POST", seed, p.first)
					}
				}
				sent[p.first] = p
			}
			for took, i := f.took(), 1; i < len(took); i++ {
				if took[i] < took[i-1] {
					overtook++
				}
			}
		})
	}
	if overtook < 100 || again < 100 {
		t.Fatalf("the line was too kind to say anything: %d overtakes, %d sent again", overtook, again)
	}
}

// "Ahead" (409) is slow down, however often it is said; no such session (404) is
// the end, for what waits and for the POSTs still being tried.
func TestWhatTheFarEndSaysToAPost(t *testing.T) {
	onFarLine(t, 20*time.Millisecond, func(t *testing.T, f *farLine, l *Link) {
		f.setWay(func(n int) (time.Duration, int) {
			if n < 3*upTries {
				return 20 * time.Millisecond, 409
			}
			return 20 * time.Millisecond, 0
		})
		ask(t, l, "/small", nil)
		if l.Conn.Closed() {
			t.Error("the session ended for a 409")
		}
	})
	synctest.Test(t, func(t *testing.T) {
		f, started := newFarLine(t, 20*time.Millisecond, answering)
		f.setWay(func(n int) (time.Duration, int) {
			if n == 1 {
				return 500 * time.Millisecond, 404
			}
			return 20 * time.Millisecond, 502
		})
		why := make(chan string, 1)
		l := RunLink(f.carrier(), started, func(said string) { why <- said })
		for range upInFlight + 3 {
			go func() { _, _ = l.Conn.Fetch(context.Background(), "GET", "/small", nil, nil) }()
			time.Sleep(2 * upGather)
		}
		if said := <-why; said != "the far end has no such session" {
			t.Errorf("the session ended: %s", said)
		}
		<-l.Done()
		synctest.Wait()
		before := f.count()
		time.Sleep(time.Minute)
		if f.count() != before {
			t.Errorf("%d POSTs went up after the end", f.count()-before)
		}
		f.far.Close("test over")
	})
}

// The answer to a POST is its status: what a far end says beside it is not read to its end.
func TestAPostsAnswerIsNotReadToItsEnd(t *testing.T) {
	body := &endless{left: 8 << 20}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	k := Carrier{URL: func(p string) string { return "http://far.test" + p }, Do: func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusNoContent, Header: http.Header{}, Body: body, Request: r}, nil
	}}
	_, started := newFarLine(t, 0, nil)
	l := &Link{k: k, ctx: ctx, Conn: NewConn(ConnOptions{Session: started.Session, Send: func([]byte, uint64, bool) {}})}
	if status, moved, _ := l.postBatch([]byte("records")); status != http.StatusNoContent || moved {
		t.Fatalf("status %d", status)
	}
	if taken := 8<<20 - body.left; taken > 64<<10 || !body.closed {
		t.Fatalf("%d bytes taken, let go %v", taken, body.closed)
	}
}

type endless struct {
	left   int
	closed bool
}

func (e *endless) Read(p []byte) (int, error) {
	if e.left == 0 {
		return 0, io.EOF
	}
	n := min(len(p), e.left)
	e.left -= n
	return n, nil
}

func (e *endless) Close() error { e.closed = true; return nil }

// A line too narrow for a full batch: 1 MB does not cross in its 20 s under 52 KB/s, went again as the same
// bytes, and the session ended. Times are the line's own (synctest).
func TestAnUploadArrivesOverANarrowLine(t *testing.T) {
	const mb = 1 << 20
	for _, one := range []struct {
		speed, size int
		most        time.Duration
	}{
		{22_000, mb * 3 / 2, 120 * time.Second},
		{44_000, mb * 3 / 2, 75 * time.Second},
		{14_000, mb * 3 / 4, 100 * time.Second},
	} {
		onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
			f.setSpeed(one.speed)
			took := ask(t, l, "/sum", bytes.Repeat([]byte{5}, one.size))
			before, spent := f.cuts()
			t.Logf("%d KB at %d KB/s: %v, %d POSTs, %d cut with %d KB", one.size>>10, one.speed/1000, took.Round(time.Second), f.count(), before, spent>>10)
			if took > one.most || spent >= one.size {
				t.Errorf("%d bytes at %d a second took %v and spent %d on POSTs that were cut", one.size, one.speed, took, spent)
			}
			// It knows the line now: the next is not cut at all.
			ask(t, l, "/sum", bytes.Repeat([]byte{6}, mb))
			if cut, _ := f.cuts(); cut != before {
				t.Errorf("at %d a second the next upload was cut %d times", one.speed, cut-before)
			}
			// And a line that got wide again has full batches again.
			f.setSpeed(0)
			ask(t, l, "/sum", bytes.Repeat([]byte{7}, 4*mb))
			if l.mu.Lock(); l.most() < upBatch {
				t.Errorf("after %d a second and then a wide line, %d bytes at once", one.speed, l.most())
			}
			l.mu.Unlock()
		})
	}
}

// Where the line carries it, nothing is cut and the upload takes what it took before the link read
// its line: 3.44 to 4.19 s then (0.8.423, 400 runs), 4.03 to 4.19 s now (1,200). A link that let the
// line stand idle after every POST took 5.16 s at the least (400). How many POSTs it is depends on
// which goroutine runs first at an instant: 8 to 10 then, 8 to 11 now, 12 to 14 for that link. So the
// time is held, with a trip to spare, and of the POSTs only that they are not twice as many.
func TestAnUploadOverAWideLineIsAsItWas(t *testing.T) {
	onFarLine(t, far, func(t *testing.T, f *farLine, l *Link) {
		f.setSpeed(2_000_000)
		took := ask(t, l, "/sum", bytes.Repeat([]byte{5}, 3<<20))
		t.Logf("3 MB at 2 MB/s: %v, %d POSTs", took.Round(10*time.Millisecond), f.count())
		const was = 4190 * time.Millisecond
		if cut, _ := f.cuts(); cut != 0 || took > was+2*far || f.count() > 16 {
			t.Errorf("%v where it was %v at the most, %d POSTs, %d cut", took, was, f.count(), cut)
		}
	})
}
