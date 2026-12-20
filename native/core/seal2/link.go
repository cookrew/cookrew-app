package seal2

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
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

const (
	retryEvery = time.Second
	upTimeout  = 20 * time.Second
	upTries    = 6
	downTries  = 8
	tickEvery  = 5 * time.Second
	upBatch    = 1024 * 1024
	upSeqSpan  = 768
)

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
	res, err := k.post(ctx, "/~seal/hello", hello)
	if err != nil {
		return nil, err
	}
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64*1024))
	res.Body.Close()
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
	res, err = k.post(ctx, "/~seal/finish", finish)
	if err != nil {
		return nil, err
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, 64*1024))
	res.Body.Close()
	if res.StatusCode == http.StatusForbidden {
		return nil, &Refused{Why: "proof"}
	}
	if res.StatusCode/100 != 2 {
		return nil, fmt.Errorf("the sealed session did not open (%d)", res.StatusCode)
	}
	return done, nil
}

// Link is a running session over the carrier (http-link.ts · runSeal2Link).
type Link struct {
	Conn *Conn

	k      Carrier
	ctx    context.Context
	cancel context.CancelFunc

	mu       sync.Mutex
	outgoing [][]byte
	firstSeq uint64
	bytesOut int
	wake     chan struct{}
	failed   bool
	// The answer being read down, and whether it was ended to be asked again elsewhere (Rehome).
	downCancel context.CancelFunc
	rehomed    bool
}

// RunLink carries a finished handshake's session until it ends or Close.
func RunLink(k Carrier, started *Started, onClose func(why string)) *Link {
	ctx, cancel := context.WithCancel(context.Background())
	l := &Link{k: k, ctx: ctx, cancel: cancel, wake: make(chan struct{}, 1)}
	l.Conn = NewConn(ConnOptions{
		Session:   started.Session,
		Initiator: true,
		Send: func(wire []byte, seq uint64, urgent bool) {
			l.mu.Lock()
			if len(l.outgoing) == 0 {
				l.firstSeq = seq
			}
			l.outgoing = append(l.outgoing, wire)
			l.bytesOut += len(wire)
			l.mu.Unlock()
			select {
			case l.wake <- struct{}{}:
			default:
			}
		},
		Backlog: func() int {
			l.mu.Lock()
			defer l.mu.Unlock()
			return l.bytesOut
		},
		OnClose: func(why string, _ bool) {
			go func() {
				// What is still on its way up is let go, or given a moment to leave.
				deadline := time.Now().Add(k.retry())
				for time.Now().Before(deadline) {
					l.mu.Lock()
					empty := len(l.outgoing) == 0 || l.failed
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
	go l.up()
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
// end writes out again all that was not acknowledged (seal2-live.ts). Posts
// are short and take the new way by themselves.
func (l *Link) Rehome() {
	l.mu.Lock()
	cancel := l.downCancel
	l.rehomed = true
	l.mu.Unlock()
	if cancel != nil {
		cancel()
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

// take is the next batch: whole records, a megabyte at most, within the sequence span.
func (l *Link) take() ([]byte, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	size, n := 0, 0
	for ; n < len(l.outgoing); n++ {
		if uint64(n) >= upSeqSpan || (size+len(l.outgoing[n]) > upBatch && n > 0) {
			break
		}
		size += len(l.outgoing[n])
	}
	if n == 0 {
		return nil, 0
	}
	body := bytes.Join(l.outgoing[:n], nil)
	l.outgoing = l.outgoing[n:]
	l.firstSeq += uint64(n)
	return body, len(body)
}

func (l *Link) up() {
	for {
		select {
		case <-l.ctx.Done():
			return
		case <-l.wake:
		}
		time.Sleep(4 * time.Millisecond) // gather what is sent together (UP_GATHER_MS)
		for {
			body, size := l.take()
			if body == nil {
				break
			}
			if !l.carry(body) {
				return
			}
			l.mu.Lock()
			l.bytesOut -= size
			l.mu.Unlock()
			l.Conn.Drained()
		}
	}
}

func (l *Link) carry(body []byte) bool {
	for tries := 0; l.ctx.Err() == nil; {
		status := l.postBatch(body)
		switch {
		case status >= 200 && status < 300:
			return true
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
		select {
		case <-l.ctx.Done():
			return false
		case <-time.After(l.k.retry() * time.Duration(min(tries+1, 5))):
		}
	}
	return false
}

func (l *Link) postBatch(body []byte) int {
	ctx, cancel := context.WithTimeout(l.ctx, upTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, l.at("/~seal/up"), bytes.NewReader(body))
	if err != nil {
		return 0
	}
	req.Header.Set("content-type", "application/octet-stream")
	res, err := l.k.Do(req)
	if err != nil {
		return 0
	}
	io.Copy(io.Discard, res.Body)
	res.Body.Close()
	return res.StatusCode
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
