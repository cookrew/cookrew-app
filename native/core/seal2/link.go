package seal2

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// The carrier over HTTP (http-link.ts): the handshake is two posts; then the
// session's records go up in posted batches and come down on one long GET,
// both at the machine's own ~seal routes through the relay.
//
//	POST /~seal/hello   hello -> { session, accept }
//	POST /~seal/finish  { session, proof }
//	POST /~seal/up?s    records, console to Mac
//	GET  /~seal/down?s&from  records, Mac to console, one long stream
//
// How much is sealed ahead of the line up, and so how long a sealed thing waits, follows the line's
// speed and its trip, never what is sealed (ahead.go).

// SlowestLine is the slowest line that still carries a session, in bytes a second: a record may be
// RecordMax long and has one POST's time (upTimeout) to cross, so a line under this never gets a
// large one across and the link gives the session up. What a sender allows a slow line reads it here.
const SlowestLine = RecordMax / int(upTimeout/time.Second)

const (
	retryEvery = time.Second
	upTimeout  = 20 * time.Second
	upTries    = 6
	downTries  = 8
	tickEvery  = 5 * time.Second
	upBatch    = 1024 * 1024

	// POSTs on the line at once (http-link.ts · UP_IN_FLIGHT). Only a record a
	// request or an answer waits for (Conn's urgent) opens one beside others: an
	// ACK, a CREDIT or a PING rides the next POST out, or opens one on an empty line.
	upInFlight = 8
	// How far past the oldest record not yet answered a POST may reach, in
	// sequence numbers (UP_SEQ_SPAN): the far end's inbox holds Window (1024) past
	// the record it waits for, so a POST that overtakes another is held there and
	// never answered "ahead".
	upSeqSpan = 768
	// Bytes on the line at once, all POSTs together (UP_BYTES_IN_FLIGHT): the relay
	// buffers each POST whole. A record larger than the room left goes when it is alone.
	upBytesInFlight = 2 * 1024 * 1024
	// What is on the line follows the line (UP_LINE_CUT, with the reasons): once a POST ran out of its
	// time, no more than this part of what was on the line with it goes on it at once, and what does not
	// fit goes again in smaller batches. A POST that filled that and crossed in a quarter of its time
	// doubles it. A record is not cut: the longest goes alone.
	upLineCut   = 8
	upLineLeast = 64 * 1024
	// How long a record waits for the ones sealed with it (UP_GATHER_MS). The goroutine
	// that sends a record seals it, so no queue of records is still being sealed when
	// this is over, which is what the other end's longer wait (UP_GATHER_MAX_MS) is for.
	upGather = 4 * time.Millisecond
)

// answerMax is the most that is read of an answer to a hello, a finish or records sent up (http-link.ts · ANSWER_MAX).
const answerMax = 64 * 1024

// Carrier is how the link reaches the machine's ~seal routes.
type Carrier struct {
	// URL is the absolute address of one of the machine's own paths.
	URL func(path string) string
	// Do sends a request (with whatever the relay asks beside it).
	Do func(*http.Request) (*http.Response, error)
	// RetryEvery is the wait after a failed post or read (tests shorten it).
	RetryEvery time.Duration
}

func (k Carrier) retry() time.Duration {
	if k.RetryEvery > 0 {
		return k.RetryEvery
	}
	return retryEvery
}

// Refused is the Mac's no to a handshake (http-link.ts · Seal2RefusedError).
type Refused struct {
	// Why: "code" (no such code), "replaced" (the Mac said it replaced it), "device" (a device hello refused), "proof".
	Why  string
	Said map[string]any
}

func (e *Refused) Error() string {
	if e.Why == "proof" {
		return "The other end could not prove who it is."
	}
	if e.Why == "device" {
		return "The machine did not let this device in."
	}
	return "The Mac did not take this connect code."
}

func (k Carrier) post(ctx context.Context, path string, body any) (*http.Response, error) {
	raw, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, k.URL(path), bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("content-type", "application/json")
	return k.Do(req)
}

// Handshake opens a code-mode session over the carrier (shakeHandsOverHttp).
func Handshake(ctx context.Context, k Carrier, code []byte) (*Started, error) {
	h, err := StartCode(code, nil)
	if err != nil {
		return nil, err
	}
	return shake(ctx, k, h.Hello, h.FinishWith, "code")
}

// shake is the handshake's two posts (shakeHandsOverHttp): the hello, then the finish
// that proves this end. refusedWhy names a 403 to the hello ("code" or "device").
func shake(ctx context.Context, k Carrier, hello any, finishWith func(json.RawMessage) *Started, refusedWhy string) (*Started, error) {
	from := time.Now()
	res, err := k.post(ctx, "/~seal/hello", hello)
	if err != nil {
		return nil, err
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, answerMax))
	res.Body.Close()
	trips := []time.Duration{time.Since(from)}
	if res.StatusCode == http.StatusForbidden {
		var said map[string]any
		_ = json.Unmarshal(raw, &said)
		why := refusedWhy
		if said != nil && said["error"] == "code replaced" {
			why = "replaced"
		}
		return nil, &Refused{Why: why, Said: said}
	}
	if res.StatusCode/100 != 2 {
		return nil, fmt.Errorf("the sealed session did not open (%d)", res.StatusCode)
	}
	var answer struct {
		Session *string         `json:"session"`
		Accept  json.RawMessage `json:"accept"`
	}
	_ = json.Unmarshal(raw, &answer)
	done := finishWith(answer.Accept)
	if done == nil || answer.Session == nil {
		return nil, &Refused{Why: "proof"}
	}
	finish := map[string]string{"session": *answer.Session, "proof": done.Finish.Proof}
	if done.Finish.Sig != "" {
		finish["sig"] = done.Finish.Sig
	}
	from = time.Now()
	res, err = k.post(ctx, "/~seal/finish", finish)
	if err != nil {
		return nil, err
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, answerMax))
	res.Body.Close()
	done.Trips = append(trips, time.Since(from))
	if res.StatusCode == http.StatusForbidden {
		return nil, &Refused{Why: "proof"}
	}
	if res.StatusCode/100 != 2 {
		return nil, fmt.Errorf("the sealed session did not open (%d)", res.StatusCode)
	}
	return done, nil
}

// upRecord is a sealed record waiting for the line.
type upRecord struct {
	wire   []byte
	seq    uint64
	urgent bool
	// tries is how many times in a row a POST with it failed.
	tries int
}

// upPost is one POST's records, from first on.
type upPost struct {
	first   uint64
	records []upRecord
	body    []byte
	// among is the bytes on the line once it was put there, its own among them.
	among int
	// asked is its bytes that a request or an answer waits for; read is what its answer is read by (ahead.go).
	asked int
	read  reading
}

// Link is a running session over the carrier (http-link.ts · runSeal2Link).
type Link struct {
	Conn *Conn

	k      Carrier
	ctx    context.Context
	cancel context.CancelFunc

	mu sync.Mutex
	// Sealed and not yet on the line, in sequence, and how many of those are urgent.
	outgoing      []upRecord
	urgentWaiting int
	// Every byte sealed and not yet taken by the far end, waiting and on the line alike.
	bytesOut int
	// The POSTs not yet answered, retries included, and their bytes.
	inFlight      map[*upPost]struct{}
	bytesInFlight int
	// The most to have on the line at once (upLineCut); 0 is upBytesInFlight, a line that never ran out.
	lineMax int
	// What the answers to POSTs said of the line, and so how much is sealed ahead of it (ahead.go);
	// pacing: a timer is set for the next of it.
	ahead     ahead
	pacing    bool
	gathering bool
	// The far end refused or is gone: what is still waiting would only be refused too.
	failed bool
	// The answer being read down, and whether it was ended to be asked again elsewhere (Rehome).
	downCancel context.CancelFunc
	rehomed    bool
	// The POSTs on the line now, each to be ended by Rehome, and how many times it was asked.
	posting map[*context.CancelFunc]struct{}
	homes   int
}

// RunLink carries a finished handshake's session until it ends or Close.
func RunLink(k Carrier, started *Started, onClose func(why string)) *Link {
	ctx, cancel := context.WithCancel(context.Background())
	l := &Link{k: k, ctx: ctx, cancel: cancel, inFlight: map[*upPost]struct{}{}, ahead: ahead{trips: slices.Clone(started.Trips)}}
	l.Conn = NewConn(ConnOptions{
		Session:   started.Session,
		Initiator: true,
		Send:      l.send,
		Backlog: func() int {
			l.mu.Lock()
			defer l.mu.Unlock()
			return l.bytesOut
		},
		Ahead: l.room,
		OnClose: func(why string, _ bool) {
			go func() {
				// What is still on its way up is let go, or given a moment to leave.
				deadline := time.Now().Add(k.retry())
				for time.Now().Before(deadline) {
					l.mu.Lock()
					empty := len(l.outgoing)+len(l.inFlight) == 0 || l.failed
					l.mu.Unlock()
					if empty {
						break
					}
					time.Sleep(20 * time.Millisecond)
				}
				cancel()
			}()
			if onClose != nil {
				onClose(why)
			}
		},
	})
	go l.listen()
	go func() {
		t := time.NewTicker(tickEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-t.C:
				l.Conn.Tick(now)
			}
		}
	}()
	return l
}

// Close says goodbye and ends the link a moment later.
func (l *Link) Close() {
	l.Conn.Goaway("closing")
	time.AfterFunc(l.k.retry(), func() {
		l.Conn.Close("closed here")
		l.cancel()
	})
}

// Done closes when the link has ended: said goodbye to, closed by the far end, or failed.
func (l *Link) Done() <-chan struct{} { return l.ctx.Done() }

// Rehome ends the long answer being read, so the next one is asked through
// whatever the carrier sends by now: a session is not its line, and the far
// end writes out again all that was not acknowledged (seal2-live.ts).
//
// The POSTs on the line are ended too, and sent again at once, the same bytes: a
// record the far end already has is answered as taken. One posted into a line
// that carries nothing would hold every record after it for its 20 s, since the
// far end delivers in sequence: the request a person makes on coming back
// waited behind a ping.
func (l *Link) Rehome() {
	l.mu.Lock()
	cancel := l.downCancel
	l.rehomed = true
	l.homes++
	posts := make([]*context.CancelFunc, 0, len(l.posting))
	for post := range l.posting {
		posts = append(posts, post)
	}
	l.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	for _, post := range posts {
		(*post)()
	}
}

// tookRehome says once whether the answer just read was ended by Rehome.
func (l *Link) tookRehome() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	was := l.rehomed
	l.rehomed = false
	return was
}

func (l *Link) at(path string) string {
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	return l.k.URL(path + sep + "s=" + url.QueryEscape(l.Conn.ID()))
}

func (l *Link) fail(why string) {
	l.mu.Lock()
	l.failed = true
	l.mu.Unlock()
	l.Conn.Close(why)
}

// room is the most of a stream's data to seal now; 0 is none until Conn.Drained.
func (l *Link) room() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	piece, wait := l.ahead.room(time.Now(), l.bytesOut)
	if wait > 0 && !l.pacing {
		l.pacing = true
		time.AfterFunc(wait, func() {
			l.mu.Lock()
			l.pacing = false
			l.mu.Unlock()
			l.Conn.Drained()
		})
	}
	return piece
}

// send takes a sealed record off the connection, in sequence.
func (l *Link) send(wire []byte, seq uint64, urgent bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.outgoing = append(l.outgoing, upRecord{wire: wire, seq: seq, urgent: urgent})
	l.bytesOut += len(wire)
	if urgent {
		l.urgentWaiting++
		l.ahead.sealed(len(wire))
	}
	// Any other record behind a POST on the line leaves when that one is answered (carry's end).
	if !l.gathering && (urgent || len(l.inFlight) == 0) {
		l.gathering = true
		time.AfterFunc(upGather, func() {
			l.mu.Lock()
			l.gathering = false
			l.mu.Unlock()
			l.flush()
		})
	}
}

// flush puts what is waiting on the line. Records leave in sequence, each in one
// POST; the far end puts POSTs that overtook each other back in order.
func (l *Link) flush() {
	l.mu.Lock()
	defer l.mu.Unlock()
	for l.mayPost() {
		post := l.take()
		if post == nil {
			return
		}
		post.read = l.ahead.leaves(time.Now(), len(l.inFlight) == 0)
		l.inFlight[post] = struct{}{}
		l.bytesInFlight += len(post.body)
		go func() {
			taken := l.carry(post)
			l.mu.Lock()
			delete(l.inFlight, post)
			l.bytesInFlight -= len(post.body)
			if taken {
				l.bytesOut -= len(post.body)
				l.ahead.taken(post.asked)
			}
			l.mu.Unlock()
			// What waits leaves before a writer hears of the room. Told first, the writer now and then sealed
			// a piece in time for this POST: a half then left in two, and no two runs over one line were alike.
			l.flush()
			if taken {
				l.Conn.Drained()
			}
		}()
	}
}

// mayPost says whether a POST may open now, under mu: always onto an empty line,
// beside others only for what a request or an answer waits for.
func (l *Link) mayPost() bool {
	if l.failed || l.ctx.Err() != nil || len(l.outgoing) == 0 {
		return false
	}
	return len(l.inFlight) == 0 || l.urgentWaiting > 0 && len(l.inFlight) < upInFlight
}

// take is the next POST off the queue, under mu: whole records, within a POST's
// size, the bytes on the line and the span, and no more that somebody waits for
// than ahead.go's half. Nil when none may go yet.
func (l *Link) take() *upPost {
	oldest := l.outgoing[0].seq
	for post := range l.inFlight {
		oldest = min(oldest, post.first)
	}
	room := min(upBatch, l.most()-l.bytesInFlight)
	size, n, asked := 0, 0, 0
	for ; n < len(l.outgoing); n++ {
		next := l.outgoing[n]
		alone := n == 0 && len(l.inFlight) == 0
		if next.seq >= oldest+upSeqSpan || size+len(next.wire) > room && !alone {
			break
		}
		if next.urgent {
			if asked > 0 && asked+len(next.wire) > l.ahead.post() {
				break
			}
			asked += len(next.wire)
		}
		size += len(next.wire)
	}
	if n == 0 {
		return nil
	}
	post := &upPost{first: l.outgoing[0].seq, records: slices.Clone(l.outgoing[:n]), body: make([]byte, 0, size), among: l.bytesInFlight + size, asked: asked}
	for _, r := range post.records {
		post.body = append(post.body, r.wire...)
		if r.urgent {
			l.urgentWaiting--
		}
	}
	l.outgoing = l.outgoing[n:]
	return post
}

// most is the most to have on the line at once, under mu.
func (l *Link) most() int {
	if l.lineMax == 0 {
		return upBytesInFlight
	}
	return l.lineMax
}

// crossed and ranOut are what a POST says of the line, by getting through or by running out of its time.
func (l *Link) crossed(post *upPost, took time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	size := len(post.body)
	l.ahead.arrived(post.read, size, time.Now())
	if most := l.most(); most < upBytesInFlight && size*2 >= most && took*4 < upTimeout {
		l.lineMax = min(upBytesInFlight, most*2)
	}
}

func (l *Link) ranOut(among int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	// A small POST that ran out says the line is dead, not narrow.
	if among > RecordMax {
		l.lineMax = max(upLineLeast, min(l.most(), among/upLineCut))
	}
}

// gaveBack puts a post's records in the queue again, in sequence, to go on the line anew; false when it fits as it is.
func (l *Link) gaveBack(post *upPost, tries int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.bytesInFlight <= l.most() || len(post.records) == 1 && len(l.inFlight) == 1 {
		return false
	}
	for _, r := range post.records {
		r.tries = tries
		l.outgoing = append(l.outgoing, r)
		if r.urgent {
			l.urgentWaiting++
		}
	}
	slices.SortFunc(l.outgoing, func(a, b upRecord) int { return cmp.Compare(a.seq, b.seq) })
	return true
}

// carry posts one batch until the far end took it: the same bytes each time, or in smaller batches where the
// line is narrower than it. False when it was not taken: the link is over, or its records wait again.
func (l *Link) carry(post *upPost) bool {
	tries := 0
	for _, r := range post.records {
		tries = max(tries, r.tries)
	}
	for again := false; l.ctx.Err() == nil; again = true {
		if again {
			l.mu.Lock()
			post.read = l.ahead.leaves(time.Now(), len(l.inFlight) == 1)
			l.mu.Unlock()
		}
		from := time.Now()
		status, moved, late := l.postBatch(post.body)
		if late {
			l.ranOut(post.among)
		}
		switch {
		case status >= 200 && status < 300:
			l.crossed(post, time.Since(from))
			return true
		case moved:
			continue // ended here to move it (Rehome): again at once, and no miss
		case status == 404:
			l.fail("the far end has no such session")
			return false
		case status == 400 || status == 413:
			l.fail(fmt.Sprintf("the far end refused a record (%d)", status))
			return false
		case status == 409:
			tries = 0
		default:
			tries++
		}
		if tries > upTries {
			l.fail("the line up stopped answering")
			return false
		}
		if late && l.gaveBack(post, tries) {
			return false
		}
		select {
		case <-l.ctx.Done():
			return false
		case <-time.After(l.k.retry() * time.Duration(min(tries+1, 5))):
		}
	}
	return false
}

// postBatch posts body once: the far end's status, 0 when none came; moved is that Rehome ended it, late that
// its time ran out.
func (l *Link) postBatch(body []byte) (status int, moved, late bool) {
	ctx, cancel := context.WithTimeout(l.ctx, upTimeout)
	defer cancel()
	l.mu.Lock()
	if l.posting == nil {
		l.posting = map[*context.CancelFunc]struct{}{}
	}
	l.posting[&cancel] = struct{}{}
	homes := l.homes
	l.mu.Unlock()
	defer func() {
		l.mu.Lock()
		delete(l.posting, &cancel)
		moved = status == 0 && l.homes != homes
		l.mu.Unlock()
		late = status == 0 && !moved && ctx.Err() == context.DeadlineExceeded
	}()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, l.at("/~seal/up"), bytes.NewReader(body))
	if err != nil {
		return 0, false, false
	}
	req.Header.Set("content-type", "application/octet-stream")
	res, err := l.k.Do(req)
	if err != nil {
		return 0, false, false
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, answerMax))
	res.Body.Close()
	return res.StatusCode, false, false
}

// readDown reads one long answer of records; true when it opened.
func (l *Link) readDown() (bool, error) {
	ctx, cancel := context.WithCancel(l.ctx)
	defer cancel()
	l.mu.Lock()
	l.downCancel = cancel
	l.mu.Unlock()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, l.at(fmt.Sprintf("/~seal/down?from=%d", l.Conn.Expecting())), nil)
	if err != nil {
		return false, err
	}
	res, err := l.k.Do(req)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()
	if res.StatusCode == 404 {
		l.fail("the far end has no such session")
		return false, nil
	}
	if res.StatusCode/100 != 2 {
		return false, nil
	}
	reader := &RecordReader{}
	buf := make([]byte, 64*1024)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			records, rerr := reader.Push(buf[:n])
			if rerr != nil {
				return true, rerr
			}
			for _, a := range l.Conn.Receive(records) {
				if a == Forged {
					l.Conn.Close("a record was tampered with")
					return true, nil
				}
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return true, nil
			}
			return true, err
		}
	}
}

func (l *Link) listen() {
	for misses := 0; l.ctx.Err() == nil && !l.Conn.Closed(); {
		opened, _ := l.readDown()
		if l.tookRehome() {
			continue // ended here to move it: asked again at once, and no miss
		}
		if opened {
			misses = 0
		} else {
			misses++
		}
		if misses >= downTries {
			l.Conn.Close("the line down closed")
			return
		}
		select {
		case <-l.ctx.Done():
			return
		case <-time.After(l.k.retry()):
		}
	}
}
