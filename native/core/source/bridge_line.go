package source

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The console's line to a browser card's cast: a WebSocket over plain HTTP
// (renderer path/bridge-socket.ts, main/socket-bridge.ts). cookrew.dev's
// relay carries requests and event streams, never a WebSocket, so the same
// socket goes as an event stream down and ordered, numbered POSTs up:
//
//	down  GET  /api/socket-bridge?path=<socket path>&v=2     id, c [n, text], f, b, hb
//	      GET  /api/socket-bridge?resume=<id>&after=<n>     the same session on a new stream
//	up    POST /api/socket-bridge/<id>                      {s, m: [text…], a: painted, v: chunk, end}
//
// A dropped stream is a pause: the session is dialled again from the last
// numbered message seen, and what was typed meanwhile goes when there is a
// way, unless it was aimed at a picture that has moved on (bridge_outbox.go).

const (
	bridgePostBatch    = 64                      // BRIDGE_POST_BATCH
	bridgeUpInFlight   = 4                       // BRIDGE_UP_IN_FLIGHT
	bridgeSilent       = 8000 * time.Millisecond // BRIDGE_SILENT_MS
	bridgePostTimeout  = 8000 * time.Millisecond // BRIDGE_POST_TIMEOUT_MS
	bridgeResumeBudget = 25 * time.Second        // BRIDGE_RESUME_BUDGET_MS
	bridgeHeardLately  = 1500 * time.Millisecond // HEARD_LATELY_MS
	bridgeDialPatience = 4000 * time.Millisecond // DIAL_PATIENCE_MS
	bridgePostRetry    = 400 * time.Millisecond  // POST_RETRY_MS
	bridgeWokeLate     = 3000 * time.Millisecond // WOKE_LATE_MS
	bridgeOutboxMax    = 512                     // OUTBOX_MAX
	// The least time between POSTs that carry nothing but an H.264 acknowledgement: the newest
	// stands for all before it, and one a chunk competed with the finger's own input (11-24).
	bridgeAckEvery  = 120 * time.Millisecond // BRIDGE_ACK_MIN_MS
	bridgeTripsKept = 16
	// The size the stream is dialled at; the view offers its own once open.
	bridgeDialW, bridgeDialH = 1280, 800
)

var bridgeDialBackoff = []time.Duration{0, 250 * time.Millisecond, 500 * time.Millisecond, time.Second, 2 * time.Second}

const (
	bridgeConnecting = iota
	bridgeOpen
	bridgeClosed
)

type bridgeBatch struct {
	s     int
	items []outboxItem
}

type bridgeLine struct {
	api *api.Client
	h   CastHandlers
	ctx context.Context
	end context.CancelFunc

	mu         sync.Mutex
	later      []func()
	state      int
	id         string
	resumable  bool
	gen        int
	stopStream context.CancelFunc
	lastN      int
	painted    int
	ackSent    int
	acksApart  bool // the Mac reads an H.264 acknowledgement as `v` (its hello said `acks`)
	chunk      int  // the newest H.264 chunk here, and the newest the Mac was told of
	chunkSent  int
	ackFlying  bool // a POST past the in-flight limit, with only `v` in it, is on its way
	ackAloneAt time.Time
	ackTimer   *time.Timer
	outbox     []outboxItem
	redo       []bridgeBatch
	nextSeq    int
	flying     int
	keysHeld   bool
	lossHeard  int64
	resumedAt  int64
	lastHeard  time.Time
	lastTick   time.Time
	resuming   bool
	attempt    int
	deadline   time.Time
	dialTimer  *time.Timer
	patience   *time.Timer
	retryTimer *time.Timer
	posts      map[*int]context.CancelFunc
	trips      []time.Duration // how long the last POSTs took, their answers the machine's own
	tripsVia   string          // the line they were timed on
}

// castStreamPath is browser-stream.ts · streamPath with no desktop token: the Mac
// adds the credential to the socket it dials, from the bridge's own request.
func castStreamPath(browserID string, w, h int, h264, preview bool, ask CastAsk) string {
	path := fmt.Sprintf("/api/browser/%s/stream?w=%d&h=%d", url.PathEscape(browserID), w, h)
	if h264 {
		path += "&h264=1" // a machine from before this is told by `codecs` once the line is open
		if preview {
			path += "&preview=1"
		}
	}
	// The view's first offer (cast-viewport.ts · dialledOffer): the machine has it a round trip before the
	// one said once the line is open, and one from before this takes no notice. Not w and h: every view
	// dials with the same two there.
	if ask.W > 0 && ask.H > 0 {
		path += fmt.Sprintf("&vw=%d&vh=%d", ask.W, ask.H)
		if ask.Scale > 0 {
			path += "&vs=" + strconv.FormatFloat(ask.Scale, 'g', -1, 64)
		}
	}
	return path
}

func openBridge(c *api.Client, browserID string, h CastHandlers) *bridgeLine {
	ctx, cancel := context.WithCancel(context.Background())
	b := &bridgeLine{api: c, h: h, ctx: ctx, end: cancel, nextSeq: 1, lossHeard: -1, posts: map[*int]context.CancelFunc{}}
	dial := func(ask CastAsk) {
		b.mu.Lock()
		defer b.unlock()
		if b.state == bridgeClosed {
			return // closed while the view was asked
		}
		b.listen("/api/socket-bridge?path=" + url.QueryEscape(castStreamPath(browserID, bridgeDialW, bridgeDialH, h.H264, h.Preview, ask)) + "&v=2")
	}
	if h.Ask == nil {
		dial(CastAsk{})
		return b
	}
	// The view is asked off the caller's goroutine: it opens its line while it is built, a moment before it
	// knows its own size.
	go func() { dial(h.Ask(ctx)) }()
	return b
}

// unlock lets go of the line, then says what happened, in order.
func (b *bridgeLine) unlock() {
	later := b.later
	b.later = nil
	b.mu.Unlock()
	for _, f := range later {
		f()
	}
}

func nowMS() int64 { return time.Now().UnixMilli() }

// listen reads one stream of the session; an older one is dropped.
func (b *bridgeLine) listen(path string) {
	b.gen++
	gen := b.gen
	if b.stopStream != nil {
		b.stopStream()
	}
	ctx, cancel := context.WithCancel(b.ctx)
	b.stopStream = cancel
	go func() {
		b.api.Stream(ctx, path, func(ev api.Event) { b.event(gen, ev) }, nil)
		b.mu.Lock()
		defer b.unlock()
		if gen != b.gen || b.state == bridgeClosed {
			return
		}
		// One session per stream: any end is ours to answer.
		if b.state == bridgeOpen && b.resumable {
			b.lost()
		} else {
			b.finish()
		}
	}()
}

func (b *bridgeLine) event(gen int, ev api.Event) {
	b.mu.Lock()
	defer b.unlock()
	if gen != b.gen || b.state == bridgeClosed {
		return
	}
	b.lastHeard = time.Now()
	switch ev.Name {
	case "id":
		if b.state == bridgeOpen {
			b.resumed()
			return
		}
		var hello struct {
			ID   any `json:"id"`
			V    any `json:"v"`
			Acks any `json:"acks"`
		}
		json.Unmarshal(ev.Data, &hello)
		id, ok := hello.ID.(string)
		if !ok {
			b.finish()
			return
		}
		b.id, b.resumable, b.state = id, hello.V == float64(2), bridgeOpen
		b.acksApart = b.resumable && hello.Acks == true
		if b.resumable {
			b.watchLine()
		}
		if b.h.OnOpen != nil {
			b.later = append(b.later, b.h.OnOpen)
		}
	case "hb":
		if b.state == bridgeOpen && b.h.OnBeat != nil {
			b.later = append(b.later, b.h.OnBeat)
		}
	case "m", "f", "v":
		// v: an H.264 chunk (socket-bridge-session.ts · videoChunk), in order and never replaced.
		var text string
		if json.Unmarshal(ev.Data, &text) == nil {
			b.deliver(text)
		}
	case "b":
		var v any
		if json.Unmarshal(ev.Data, &v) == nil {
			out, _ := json.Marshal(v)
			b.deliver(string(out))
		}
	case "c":
		var pair []any
		if json.Unmarshal(ev.Data, &pair) != nil || len(pair) < 2 {
			return
		}
		n, okN := pair[0].(float64)
		text, okT := pair[1].(string)
		if !okN || !okT || int(n) <= b.lastN {
			return
		}
		b.lastN = int(n)
		b.deliver(text)
	}
}

// castMessage is a socket's text as the view takes it: a frame's base64 as its bytes.
func castMessage(text string) map[string]any {
	text = strings.TrimSpace(text)
	if !strings.HasPrefix(text, "{") {
		return nil
	}
	var m map[string]any
	if json.Unmarshal([]byte(text), &m) != nil {
		return nil
	}
	if m["t"] == "frame" {
		if d, ok := m["data"].(string); ok {
			if strings.HasPrefix(d, "data:") {
				m["jpeg"] = dataURLBytes(d)
			} else if raw, err := base64.StdEncoding.DecodeString(d); err == nil {
				m["jpeg"] = raw
			}
			delete(m, "data")
		}
	}
	// An H.264 chunk's base64 as its bytes too (cast-video.ts · readVideoChunk), decoded once here.
	if m["t"] == "vframe" {
		if d, ok := m["data"].(string); ok {
			if raw, err := base64.StdEncoding.DecodeString(d); err == nil {
				m["h264"] = raw
			}
			delete(m, "data")
		}
	}
	return m
}

// CastRemote is a line that crosses a network (the relay's bridge): its view
// asks for H.264 (cast-video.ts), which a line to this Mac's own daemon has no
// use for — the console's local view never asks either (useBrowserStream.ts).
type CastRemote interface {
	Remote() bool
}

// Remote says this line goes through the relay.
func (b *bridgeLine) Remote() bool { return true }

// Via names the direct line this line's requests ride now (viaOf); "" through the relay.
func (b *bridgeLine) Via() string { return viaOf(b.api) }

// Via names the direct line this machine's session rides now (viaOf); "" through the relay.
func (r *Remote) Via() string { return viaOf(r.API) }

// Held says why this machine's session is still on the relay (console · Relay.HeldOf); "" when it
// is not, or nothing is known.
func (r *Remote) Held() string {
	teller, at := lineTeller[interface{ HeldOf(string) string }](r.API)
	if at == "" {
		return ""
	}
	return teller.HeldOf(at)
}

// viaOf is the direct line a client's requests ride, as its transport says it (console ·
// Relay.ViaOf); "" through the relay, and on a transport that names none.
func viaOf(c *api.Client) string {
	teller, at := lineTeller[interface{ ViaOf(string) string }](c)
	if at == "" {
		return ""
	}
	return teller.ViaOf(at)
}

// lineTeller is a client's transport as one that tells of its line, and the address to ask it
// about; "" when it tells nothing.
func lineTeller[T any](c *api.Client) (teller T, at string) {
	if c == nil || c.HTTP == nil {
		return teller, ""
	}
	teller, ok := c.HTTP.Transport.(T)
	if !ok {
		return teller, ""
	}
	at, err := c.URL("/")
	if err != nil {
		return teller, ""
	}
	return teller, at
}

func (b *bridgeLine) deliver(text string) {
	if b.state != bridgeOpen || b.h.OnMessage == nil {
		return
	}
	if m := castMessage(text); m != nil {
		b.later = append(b.later, func() { b.h.OnMessage(m) })
	}
}

func intOf(v any) int {
	switch n := v.(type) {
	case int:
		return n
	case float64:
		return int(n)
	}
	return 0
}

// Send is what the view says to the page. A paint receipt rides the next POST as `a`, an H.264
// acknowledgement as `v`: the Mac's next chunk waits on it, so it never queues behind input.
func (b *bridgeLine) Send(msg map[string]any) {
	b.mu.Lock()
	defer b.unlock()
	if msg["t"] == "painted" {
		if seq := intOf(msg["seq"]); b.state == bridgeOpen && b.resumable && seq > b.painted {
			b.painted = seq
			b.pump()
		}
		return
	}
	if b.state != bridgeOpen || b.id == "" {
		return
	}
	if msg["t"] == "vack" && b.acksApart {
		if n := intOf(msg["n"]); n > b.chunk {
			b.chunk = n
			b.pump()
		}
		return
	}
	text := encodeMsg(msg)
	// A press on a picture nobody can vouch for goes nowhere, nor what is typed for it.
	if b.resuming && aimedInput(text) {
		b.keysHeld = true
		return
	}
	item := outboxItem{text: text, at: nowMS()}
	if n := len(b.outbox); n > 0 {
		if folded, ok := coalesceInput(b.outbox[n-1].text, text); ok {
			item.text = folded
			b.outbox[n-1] = item
			b.pump()
			return
		}
	}
	b.outbox = append(b.outbox, item)
	if over := len(b.outbox) - bridgeOutboxMax; over > 0 {
		b.outbox = b.outbox[over:]
	}
	b.pump()
}

func (b *bridgeLine) strip(items []outboxItem) []outboxItem {
	check := staleCheck{now: nowMS(), keysHeld: b.keysHeld, heardAt: b.lossHeard, until: b.resumedAt}
	if b.resuming {
		check.until = -1
	}
	out, held := stripStale(items, check)
	b.keysHeld = held
	return out
}

func (b *bridgeLine) takeBatch() *bridgeBatch {
	if len(b.redo) > 0 {
		again := b.redo[0]
		b.redo = b.redo[1:]
		return &bridgeBatch{s: again.s, items: b.strip(again.items)}
	}
	if len(b.outbox) == 0 {
		return nil
	}
	n := min(bridgePostBatch, len(b.outbox))
	items := b.strip(b.outbox[:n])
	b.outbox = b.outbox[n:]
	batch := &bridgeBatch{s: b.nextSeq, items: items}
	b.nextSeq += len(items)
	return batch
}

func texts(batch *bridgeBatch) []string {
	out := make([]string, len(batch.items))
	for i, it := range batch.items {
		out[i] = it.text
	}
	return out
}

// pump sends in order and numbered; the Mac sorts out two that overtake.
func (b *bridgeLine) pump() {
	if b.id == "" || b.state != bridgeOpen || b.retryTimer != nil {
		return
	}
	limit := 1
	if b.resumable {
		limit = bridgeUpInFlight
	}
	for b.flying < limit {
		batch := b.takeBatch()
		ack := 0
		if b.painted > b.ackSent {
			ack = b.painted
		}
		chunk := 0
		if b.chunk > b.chunkSent {
			chunk = b.chunk
		}
		if batch == nil && ack == 0 && (chunk == 0 || !b.ackMayGo()) {
			return
		}
		b.ackSent, b.chunkSent = b.painted, b.chunk
		body := map[string]any{}
		if b.resumable {
			if batch != nil {
				body["s"], body["m"] = batch.s, texts(batch)
			}
			if ack > 0 {
				body["a"] = ack
			}
			if chunk > 0 {
				body["v"] = chunk
			}
		} else {
			body["m"] = []string{}
			if batch != nil {
				body["m"] = texts(batch)
			}
		}
		b.flying++
		b.post(body, batch, false)
	}
	// Every POST is busy with input: one more may go for the acknowledgement alone.
	if !b.ackFlying && !b.resuming && b.chunk > b.chunkSent && b.ackMayGo() {
		b.chunkSent, b.ackFlying = b.chunk, true
		b.post(map[string]any{"v": b.chunk}, nil, true)
	}
}

// ackMayGo holds POSTs that carry an acknowledgement alone bridgeAckEvery apart; too soon, the line
// is pumped again when the time is up. On a direct link a POST costs a few ms and the Mac's window
// is a round trip of bytes: there the gap would be the longest wait on the line, and none is kept.
func (b *bridgeLine) ackMayGo() bool {
	wait := bridgeAckEvery - time.Since(b.ackAloneAt)
	if via := b.Via(); wait <= 0 || (via != "" && !strings.HasPrefix(via, "turn:")) {
		b.ackAloneAt = time.Now()
		return true
	}
	if b.ackTimer == nil {
		b.ackTimer = time.AfterFunc(wait, func() {
			b.mu.Lock()
			defer b.unlock()
			b.ackTimer = nil
			b.pump()
		})
	}
	return false
}

type posted int

const (
	postedOK posted = iota
	postedGone
	postedRetry
)

func (b *bridgeLine) postOnce(ctx context.Context, id string, body map[string]any) (posted, error) {
	err := b.api.Do(ctx, http.MethodPost, "/api/socket-bridge/"+url.PathEscape(id), body, nil)
	var he *api.HTTPError
	switch {
	case err == nil:
		return postedOK, nil
	case errors.As(err, &he):
		// The relay busy or the Mac's line down goes again; a refusal will not change.
		if he.Status >= 500 || he.Status == http.StatusTooManyRequests {
			return postedRetry, nil
		}
		return postedGone, nil
	}
	return postedOK, err
}

// post sends one body; ackAlone is the acknowledgement past the in-flight limit.
func (b *bridgeLine) post(body map[string]any, batch *bridgeBatch, ackAlone bool) {
	id := b.id
	ctx, cancel := context.WithTimeout(b.ctx, bridgePostTimeout)
	key := new(int)
	b.posts[key] = cancel
	postedAt := nowMS()
	go func() {
		answer, err := b.postOnce(ctx, id, body)
		cancel()
		b.mu.Lock()
		defer b.unlock()
		delete(b.posts, key)
		if ackAlone {
			b.ackFlying = false
		} else {
			b.flying--
		}
		if b.state != bridgeOpen {
			return
		}
		switch {
		case err != nil:
			b.again(batch)
			// Proof the path died, unless a newer line has already replaced it: the POSTs that line
			// put an end to (resumed) can be of the same millisecond, and it was dialled again for them.
			if b.resumable && !ackAlone && !b.resuming && postedAt > b.resumedAt {
				b.lost()
			}
		case answer == postedGone:
			b.finish()
		case answer == postedRetry:
			b.again(batch)
		default:
			if via := b.Via(); via != b.tripsVia {
				b.trips, b.tripsVia = nil, via // the other line's say nothing of this one
			}
			b.trips = append(b.trips[max(0, len(b.trips)-bridgeTripsKept+1):], time.Duration(nowMS()-postedAt)*time.Millisecond)
			b.pump()
		}
	}()
}

// RoundTrip is the line's round trip lately: the fastest of the last POSTs, as the others waited
// for something; 0 before one was answered.
func (b *bridgeLine) RoundTrip() time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.trips) == 0 {
		return 0
	}
	return max(slices.Min(b.trips), time.Millisecond)
}

func (b *bridgeLine) again(batch *bridgeBatch) {
	if b.state != bridgeOpen {
		return
	}
	if !b.resumable {
		b.pump()
		return
	}
	if batch != nil {
		b.redo = append(b.redo, *batch)
		slices.SortFunc(b.redo, func(x, y bridgeBatch) int { return x.s - y.s })
	}
	b.ackSent, b.chunkSent = 0, 0
	if b.retryTimer != nil {
		return
	}
	b.retryTimer = time.AfterFunc(bridgePostRetry, func() {
		b.mu.Lock()
		defer b.unlock()
		b.retryTimer = nil
		b.pump()
	})
}

// watchLine declares the line dead on silence, or on a tick that came late (the machine slept).
func (b *bridgeLine) watchLine() {
	b.lastHeard = time.Now()
	b.lastTick = b.lastHeard
	go func() {
		t := time.NewTicker(time.Second)
		defer t.Stop()
		for {
			select {
			case <-b.ctx.Done():
				return
			case <-t.C:
			}
			b.mu.Lock()
			now := time.Now()
			slept := now.Sub(b.lastTick) > bridgeWokeLate
			b.lastTick = now
			switch {
			case b.state != bridgeOpen:
			case b.resuming:
			case slept && now.Sub(b.lastHeard) > bridgeHeardLately:
				b.lost()
			case now.Sub(b.lastHeard) > bridgeSilent:
				b.lost()
			}
			b.unlock()
		}
	}()
}

func (b *bridgeLine) dropStream() {
	b.gen++
	if b.stopStream != nil {
		b.stopStream()
		b.stopStream = nil
	}
}

func (b *bridgeLine) clearPatience() {
	if b.patience != nil {
		b.patience.Stop()
		b.patience = nil
	}
}

// patienceOut is the end of a dial's patience, with the lock held. Stop cannot
// hold back a timer that fired and waits for the lock: one taken away meanwhile
// (the line came back, or is dialled anew) does nothing, where it dropped the
// line that had just come back and dialled once more.
func (b *bridgeLine) patienceOut(mine *time.Timer) {
	if b.patience != mine {
		return
	}
	b.patience = nil
	b.lost()
}

// lost dials the line again, for as long as the budget lasts.
func (b *bridgeLine) lost() {
	if b.state != bridgeOpen {
		return
	}
	b.dropStream()
	b.clearPatience()
	if !b.resuming {
		b.resuming = true
		b.lossHeard = b.lastHeard.UnixMilli()
		b.attempt = 0
		b.deadline = time.Now().Add(bridgeResumeBudget)
		b.tellResuming(true)
	}
	if b.dialTimer != nil {
		return
	}
	wait := bridgeDialBackoff[min(b.attempt, len(bridgeDialBackoff)-1)]
	b.attempt++
	b.dialTimer = time.AfterFunc(wait, func() {
		b.mu.Lock()
		defer b.unlock()
		b.dialTimer = nil
		b.dial()
	})
}

func (b *bridgeLine) tellResuming(on bool) {
	if b.h.OnResuming != nil {
		b.later = append(b.later, func() { b.h.OnResuming(on) })
	}
}

func (b *bridgeLine) dial() {
	id := b.id
	if b.state != bridgeOpen || id == "" {
		return
	}
	if time.Now().After(b.deadline) {
		b.finish()
		return
	}
	b.listen(fmt.Sprintf("/api/socket-bridge?resume=%s&after=%d", url.QueryEscape(id), b.lastN))
	var mine *time.Timer
	mine = time.AfterFunc(bridgeDialPatience, func() {
		b.mu.Lock()
		defer b.unlock()
		b.patienceOut(mine)
	})
	b.patience = mine
	// A stream refused looks like any failed connect; a POST says whether the
	// Mac still holds the session, so a restarted Mac costs one try.
	painted := b.painted
	go func() {
		ctx, cancel := context.WithTimeout(b.ctx, bridgePostTimeout)
		defer cancel()
		answer, err := b.postOnce(ctx, id, map[string]any{"a": painted})
		if err == nil && answer == postedGone {
			b.mu.Lock()
			defer b.unlock()
			b.finish()
		}
	}()
}

func (b *bridgeLine) resumed() {
	b.clearPatience()
	if !b.resuming {
		return
	}
	b.resuming = false
	b.resumedAt = nowMS()
	b.tellResuming(false)
	// What is still in flight went down the old line and may never answer.
	for _, cancel := range b.posts {
		cancel()
	}
	b.pump()
}

// finish ends the line from this side or the Mac's: the view is told once.
func (b *bridgeLine) finish() {
	if b.state == bridgeClosed {
		return
	}
	b.state = bridgeClosed
	b.outbox, b.redo = nil, nil
	for _, t := range []*time.Timer{b.dialTimer, b.patience, b.retryTimer, b.ackTimer} {
		if t != nil {
			t.Stop()
		}
	}
	b.dialTimer, b.patience, b.retryTimer, b.ackTimer = nil, nil, nil, nil
	b.dropStream()
	b.end()
	if b.h.OnClose != nil {
		b.later = append(b.later, b.h.OnClose)
	}
}

// Close says goodbye (best effort: the Mac's own clock ends a session nobody does).
func (b *bridgeLine) Close() {
	b.mu.Lock()
	defer b.unlock()
	if b.state == bridgeClosed {
		return
	}
	if id := b.id; b.resumable && id != "" {
		body := map[string]any{"end": true}
		if leaving := b.takeBatch(); leaving != nil {
			body["s"], body["m"] = leaving.s, texts(leaving)
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), bridgePostTimeout)
			defer cancel()
			b.postOnce(ctx, id, body)
		}()
	}
	b.finish()
}
