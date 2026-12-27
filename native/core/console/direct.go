package console

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/rtcplane"
	"github.com/cookrew/cookrew-app/native/core/seal2"
)

// A MACHINE'S DIRECT LINE (the React console's path/rtc-adopt.ts, plane-switch.ts).
//
// The sealed session to a machine is carried by the relay: every record crosses
// it, twice for a press and the picture after it. The Mac also answers a
// WebRTC knock sent through that same session (mobile-api.ts · /api/rtc/offer,
// rtc-peer.ts), and the data channel that opens then carries the relay's own
// requests straight between the two (LAN, tailnet, or through the NATs). The
// session is not its line (seal2 · Rehome): once a direct line is up the
// session's records go over it, and when it ends they go through the relay
// again, with nothing asked twice or lost. The relay stays the way in, the way
// back, and the only way for a machine that offers no direct line.
//
// THE STAGES (shared/rtc-offer-body.ts, the old console's rtc-stun.ts). A plain
// knock ({sdp}) is answered on the Mac's LAN and tailnet addresses: the line
// opens where the two share a network. For a machine the registry lists at the
// one relay node the Mac takes STUN and TURN from (rtc-trusted-node.ts), the
// knock is public: this end asks that node's STUN server for its own public
// address and tells the Mac `stun: true`, so the line may open across the
// internet with no relay in the middle; when that is answered and never
// opens, one more knock says `turn: true` and the Mac may offer its relay
// candidate at the node. Binding STUN answers anyone: no credential is asked.

// DirectLine is one open direct line to a machine (core/rtcplane · Bridge).
type DirectLine interface {
	// Do sends a request whose URL path is the machine's own path.
	Do(*http.Request) (*http.Response, error)
	// Done closes when the line has ended, however it ended.
	Done() <-chan struct{}
	// Via names what the line runs on, as the Mac said it (a LAN address, direct:stun, turn:<node>).
	Via() string
	Close()
}

// DirectKnock sends one offer to the machine through its sealed session: the
// body of POST /api/rtc/offer in, the status and the answer's body out.
type DirectKnock func(ctx context.Context, body []byte) (status int, answer []byte, err error)

// DirectDial opens a direct line to a machine, knocking with knock. public: the
// machine is listed at the relay node, so the public stages are tried too.
type DirectDial func(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error)

// The one relay node the direct link takes STUN and TURN from, as the Mac holds
// it (rtc-trusted-node.ts): its id and exact origin in the registry's listing,
// and its STUN server.
const (
	rtcNodeID     = "hkg-1"
	rtcNodeOrigin = "https://relay-hkg.cookrew.dev"
	rtcNodeSTUN   = "stun:relay-hkg.cookrew.dev:3478"
)

// listsRTCNode says whether a listing row's `nodes` names exactly that node.
func listsRTCNode(raw json.RawMessage) bool {
	var nodes []struct {
		ID     string `json:"id"`
		Origin string `json:"origin"`
	}
	if json.Unmarshal(raw, &nodes) != nil {
		return false
	}
	for _, node := range nodes {
		if node.ID == rtcNodeID && node.Origin == rtcNodeOrigin {
			return true
		}
	}
	return false
}

// publicDirect says whether the machine's knocks take the public stages.
func (r *Relay) publicDirect(machine string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.rtcNodes[strings.ToLower(machine)]
}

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
	directKnockMax          = 256 * 1024
	// How often the device's network is looked at (Relay.Network): on another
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

// directLine is the machine's open direct line, or nil.
func (r *Relay) directLine(machine string) DirectLine {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.directs[machine]
}

// DirectVia names the direct line a machine's session runs on; "" on the relay.
func (r *Relay) DirectVia(machine string) string {
	if line := r.directLine(machine); line != nil {
		return line.Via()
	}
	return ""
}

// ViaOf is DirectVia for the machine a relay address reaches; "" for any other address.
func (r *Relay) ViaOf(u string) string {
	if machine := r.machineAt(u); machine != "" {
		return r.DirectVia(machine)
	}
	return ""
}

// machineAt is the machine a relay address reaches; "" for any other address.
func (r *Relay) machineAt(u string) string {
	rest, ok := strings.CutPrefix(u, strings.TrimRight(r.APIOrigin, "/")+RelayPrefix+"/")
	if !ok {
		return ""
	}
	machine, _, _ := strings.Cut(rest, "/")
	return strings.ToLower(machine)
}

func (r *Relay) setDirect(machine string, line DirectLine) {
	r.mu.Lock()
	if r.directs == nil {
		r.directs = map[string]DirectLine{}
	}
	r.directs[machine] = line
	delete(r.helds, machine)
	r.mu.Unlock()
}

// dropDirect lets a machine's line go, if it is still that one.
func (r *Relay) dropDirect(machine string, line DirectLine) {
	r.mu.Lock()
	if r.directs[machine] == line {
		delete(r.directs, machine)
	}
	r.mu.Unlock()
	line.Close()
}

// carry sends one of a sealed session's own requests: over the machine's
// direct line while it has one, through the relay otherwise. A line that fails
// a request is let go, and that request goes through the relay.
func (r *Relay) carry(machine string, req *http.Request) (*http.Response, error) {
	line := r.directLine(machine)
	if line == nil {
		return r.plain(req)
	}
	_, route, ok := r.machineOf(req.URL.String())
	if !ok {
		return r.plain(req)
	}
	out := req.Clone(req.Context())
	u := *req.URL
	u.Path, u.RawPath = "/"+route, ""
	if at := strings.IndexByte(route, '?'); at >= 0 {
		u.Path, u.RawQuery = "/"+route[:at], route[at+1:]
	}
	out.URL = &u
	res, err := line.Do(out)
	if err == nil {
		return res, nil
	}
	if req.Context().Err() != nil {
		return nil, err // the asker went away: not the line's doing
	}
	r.dropDirect(machine, line)
	if req.GetBody != nil {
		body, berr := req.GetBody()
		if berr != nil {
			return nil, err
		}
		req.Body = body
	} else if req.Body != nil && req.Body != http.NoBody {
		return nil, err // its body is spent: the session sends it again by itself
	}
	return r.plain(req)
}

// knockThrough is the knock of a machine: the offer posted through its sealed
// session, with the key this device holds for the machine. Every other request
// of the session gets that key from the API's client (core/api · Client.Token);
// the knock is made here, below it, and went without one. The machine answers a
// knock to its owner alone (mobile-api.ts · /api/rtc/offer, as rtc-offer.ts sent
// authHeaders with it), so each one was refused before an answer was made and
// no direct line opened.
//
// It is marked CodeSealed: the key and this device's addresses leave inside the
// session the connect code seals, or the knock is not sent.
func (r *Relay) knockThrough(machine string) DirectKnock {
	return func(ctx context.Context, body []byte) (int, []byte, error) {
		return r.ownAsk(ctx, machine, "/api/rtc/offer", body)
	}
}

// ownAsk posts this device's own word about a direct line to the machine, as knockThrough says it leaves.
func (r *Relay) ownAsk(ctx context.Context, machine, path string, body []byte) (int, []byte, error) {
	req, err := http.NewRequestWithContext(CodeSealed(ctx), http.MethodPost, r.Base(machine)+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("content-type", "application/json")
	if key, held := r.Kept.Get(TokenKey(machine)); held && key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := r.RoundTrip(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(res.Body, directKnockMax+1))
	if err != nil {
		return 0, nil, err
	}
	if len(answer) > directKnockMax {
		return 0, nil, errors.New("the machine's answer is too long")
	}
	return res.StatusCode, answer, nil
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

// seekDirect looks for a direct line for as long as the session lives: one
// line at a time, the session moved onto it when it opens and back when it ends.
func (r *Relay) seekDirect(machine string, link *seal2.Link) {
	dial := r.Direct
	if dial == nil {
		return
	}
	wait := r.DirectEvery
	network := func() string {
		if r.Network == nil {
			return ""
		}
		return r.Network()
	}
	look := directNetworkEvery
	if r.directLook > 0 {
		look = r.directLook
	} else if wait > 0 {
		look = wait
	}
	// moved waits until the device is on another network than `on`; never, when nothing tells.
	moved := func(on string, stop <-chan struct{}) <-chan struct{} {
		out := make(chan struct{})
		if r.Network == nil {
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
	sleep := func(d time.Duration, unproved bool) bool {
		if wait > 0 {
			d = wait
		}
		t := time.NewTimer(d)
		defer t.Stop()
		stop := make(chan struct{})
		defer close(stop)
		asleep := r.rest.asleep()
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
		case <-link.Done():
			return false
		}
		return !link.Conn.Closed()
	}
	// Every knock ends with the session.
	alive, ended := context.WithCancel(context.Background())
	defer ended()
	go func() {
		select {
		case <-link.Done():
			ended()
		case <-alive.Done():
		}
	}()
	for !link.Conn.Closed() {
		if r.rest.wait(alive) != nil {
			return
		}
		public, within := r.publicDirect(machine), directDialTimeout
		if public {
			within = directPublicDialTimeout
		}
		began := time.Now()
		ctx, cancel := context.WithTimeout(alive, within)
		line, err := safeDial(ctx, dial, machine, public, r.knockThrough(machine))
		cancel()
		if err != nil || line == nil {
			misses++
			if alive.Err() == nil {
				r.missed(machine, began, err)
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
		if link.Conn.Closed() {
			line.Close()
			return
		}
		r.setDirect(machine, line)
		link.Rehome()
		since := time.Now()
		stop := make(chan struct{})
		elsewhere, why := false, ""
		asleep, away := r.rest.asleep(), moved(network(), stop)
		sample := time.NewTimer(directSampleFirst)
		for why == "" {
			select {
			case <-sample.C:
				r.tell(machine, lineStep("open", line, since))
				sample.Reset(directSampleEvery)
			case <-asleep:
				elsewhere, why = true, "at rest" // let go of at rest, and looked for at once on waking
			case <-line.Done():
				why = whyEnded(line)
			case <-link.Done():
				why = "session ended"
			case <-away:
				elsewhere, why = true, "network changed" // the line may be gone with the network: not waited for
			}
		}
		sample.Stop()
		close(stop)
		ended := lineStep("ended", line, since)
		ended.Why = why
		r.dropDirect(machine, line)
		link.Rehome() // what was being read on it is asked again, through the relay
		r.tell(machine, ended)
		if elsewhere {
			continue
		}
		if !sleep(directAfterEnd, false) {
			return
		}
	}
}
