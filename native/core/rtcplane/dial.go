package rtcplane

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

// The old console's clocks for opening a link (path/rtc-link.ts).
const (
	// BridgeLabel is the data channel the Mac runs its bridge on (rtc-peer.ts · RTC_BRIDGE_LABEL).
	BridgeLabel = "cookrew-bridge"
	// GatherWithin is how long the offer waits for its candidates before it goes with what it has.
	GatherWithin = 1500 * time.Millisecond
	// GatherWithinSTUN is the same with a STUN server to ask: a round trip to it, and retries.
	GatherWithinSTUN = 2500 * time.Millisecond
	// OpenWithin is from the answer set to the Mac's first frame; past it the link is not there.
	OpenWithin = 6 * time.Second
	// DisconnectGrace: `disconnected` is a blip as often as an end; only one
	// that has not healed in this long closes the link.
	DisconnectGrace = 10 * time.Second
)

// Options is one knock on one machine.
type Options struct {
	// Machine is the Mac the link is opened to, by the registry's id (the device
	// id in the account's listing). The answer is set only when it is bound to
	// the key that id is a hash of (VerifyBind); empty, nothing is even sent.
	Machine string
	// Stun and Turn are the stage asked of the Mac (OfferBody).
	Stun, Turn bool
	// ICEServers are STUN URLs for this end ("stun:host:port"). None by default,
	// which is all a LAN or tailnet link needs: the Mac's candidates come inside
	// its answer. Off the LAN the old console handed the browser the Mac's relay
	// node's STUN server on every knock (path/rtc-stun.ts), so this end offers
	// its public address too: the Mac checks a public pair, and lets its TURN
	// relay through, only towards an address the offer named.
	ICEServers []string
	// Knock posts the offer to the Mac's /api/rtc/offer (inside the sealed
	// session: the Mac refuses it anywhere else) and returns its answer (ReadAnswer).
	Knock func(ctx context.Context, offer OfferBody) (Answer, error)
	// Timing is the open link's clocks; zero members are the old console's.
	Timing Timing
	// GatherTimeout, OpenTimeout and Grace override GatherWithin(STUN), OpenWithin and DisconnectGrace.
	GatherTimeout, OpenTimeout, Grace time.Duration

	// Loopback offers this end's loopback address too: a Mac end on this same machine (the tests).
	Loopback bool
}

// UnboundError is an answer that did not prove it came from the Mac: no link is
// made, and the old console asked such a Mac far less often (every knock hands
// the relay both ends' addresses). Why is one of bind.go's errors.
type UnboundError struct{ Why error }

func (e *UnboundError) Error() string {
	return "rtcplane: the answer is not bound to the Mac: " + e.Why.Error()
}
func (e *UnboundError) Unwrap() error { return e.Why }

// ErrNoAnswer is a knock nothing answered, or answered with no SDP this end could set.
var ErrNoAnswer = errors.New("rtcplane: no answer")

// ErrNeverOpened is an answer that proved the Mac and whose link then did not
// open in time: no pair of addresses reached, on this stage.
var ErrNeverOpened = errors.New("rtcplane: the link never opened")

// NeverOpenedError is ErrNeverOpened with where the link stuck: the states of
// ICE, the connection and the channel (ICE and Connection "" when the peer ended
// first), and how many candidates of each kind the offer held.
type NeverOpenedError struct{ ICE, Connection, Stuck, Offer string }

func (e *NeverOpenedError) Error() string {
	return fmt.Sprintf("%v (%s; offer %s)", ErrNeverOpened, e.Stuck, e.Offer)
}
func (e *NeverOpenedError) Unwrap() error { return ErrNeverOpened }

// peerChannel is the bridge's channel on a peer connection it owns: closing it closes the peer.
type peerChannel struct {
	pc   *webrtc.PeerConnection
	dc   *webrtc.DataChannel
	once sync.Once
	// gone closes when the peer has been closed and its goroutines have ended.
	gone chan struct{}
}

func (c *peerChannel) Send(text string) error { return c.dc.SendText(text) }
func (c *peerChannel) Buffered() uint64       { return c.dc.BufferedAmount() }

func (c *peerChannel) Listen(message func(string), closed func(string)) {
	c.dc.OnMessage(func(m webrtc.DataChannelMessage) { message(string(m.Data)) })
	c.dc.OnClose(func() { closed("channel closed") })
}

// Close closes the channel and the peer, on a goroutine of its own: it is
// called from the peer's own callbacks, which a close must not wait in.
func (c *peerChannel) Close() error {
	c.once.Do(func() {
		go func() {
			defer close(c.gone)
			_ = c.dc.Close()
			closePeer(c.pc)
		}()
	})
	return nil
}

// Dial opens a direct link to opts.Machine (rtc-link.ts · connectRtcLink): a
// peer with the bridge's data channel, an offer that waits for its candidates
// and goes whole, the Mac's answer by opts.Knock, set only once its binding
// verifies over this very offer, then the wait for the Mac's first frame.
// Whatever fails, nothing is left open.
//
// The errors: ErrNoMachine (nothing was sent), ErrNoAnswer, *UnboundError (the
// answer was refused), ErrNeverOpened, or ctx's own.
func Dial(ctx context.Context, opts Options) (*Bridge, error) {
	if opts.Machine == "" {
		// A caller that could never check the answer sends no offer: the relay then never sees its addresses.
		return nil, ErrNoMachine
	}
	if opts.Knock == nil {
		return nil, errors.New("rtcplane: no way to knock")
	}
	pc, err := newPeer(opts.ICEServers, opts.Loopback)
	if err != nil {
		return nil, fmt.Errorf("rtcplane: no peer connection: %w", err)
	}
	ordered := true
	dc, err := pc.CreateDataChannel(BridgeLabel, &webrtc.DataChannelInit{Ordered: &ordered})
	if err != nil {
		closePeer(pc)
		return nil, fmt.Errorf("rtcplane: no data channel: %w", err)
	}
	// Listened to from the start: on a LAN the Mac's first frame can arrive as the answer goes in.
	channel := &peerChannel{pc: pc, dc: dc, gone: make(chan struct{})}
	bridge := NewBridge(channel, opts.Timing)
	watchPeer(pc, bridge, orDefault(opts.Grace, DisconnectGrace))

	fail := func(reason string, err error) (*Bridge, error) {
		bridge.shut(reason)
		return nil, err
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		return fail("no answer", fmt.Errorf("%w: no offer: %v", ErrNoAnswer, err))
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		return fail("no answer", fmt.Errorf("%w: no offer: %v", ErrNoAnswer, err))
	}
	gatherWithin := GatherWithin
	if len(opts.ICEServers) > 0 {
		gatherWithin = GatherWithinSTUN
	}
	if !waitFor(ctx, gathered, orDefault(opts.GatherTimeout, gatherWithin)) {
		return fail("no answer", ctx.Err())
	}
	local := pc.LocalDescription()
	if local == nil {
		return fail("no answer", fmt.Errorf("%w: no offer", ErrNoAnswer))
	}
	// The offer checked is the very one sent: its fingerprint is this end's own.
	offerSDP := local.SDP
	answer, err := opts.Knock(ctx, OfferBody{SDP: offerSDP, Stun: opts.Stun, Turn: opts.Turn})
	if err != nil {
		if ctx.Err() != nil {
			return fail("no answer", ctx.Err())
		}
		return fail("no answer", fmt.Errorf("%w: %w", ErrNoAnswer, err))
	}
	if !answerFits(answer.SDP) {
		return fail("no answer", ErrNoAnswer)
	}
	if why := VerifyBind(offerSDP, answer.SDP, answer.Bind, opts.Machine); why != nil {
		return fail("unbound", &UnboundError{Why: why})
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer.SDP}); err != nil {
		return fail("no answer", fmt.Errorf("%w: answer not applied: %v", ErrNoAnswer, err))
	}
	open := time.NewTimer(orDefault(opts.OpenTimeout, OpenWithin))
	defer open.Stop()
	select {
	case <-bridge.Ready():
		return bridge, nil
	case <-ctx.Done():
		return fail("never opened", ctx.Err())
	case <-bridge.Done():
		return nil, &NeverOpenedError{Stuck: bridge.Err().(*ClosedError).Reason, Offer: kindsText(offerSDP)}
	case <-open.C:
		// Read before the peer is closed, which would make every state "closed".
		stuck := &NeverOpenedError{ICE: pc.ICEConnectionState().String(), Connection: pc.ConnectionState().String(), Offer: kindsText(offerSDP)}
		stuck.Stuck = fmt.Sprintf("ice %s, conn %s, ch %s", stuck.ICE, stuck.Connection, dc.ReadyState())
		return fail("never opened", stuck)
	}
}

func kindsText(offerSDP string) string {
	host, mdns, srflx := candidateKinds(offerSDP)
	return fmt.Sprintf("%d host, %d mdns, %d srflx", host, mdns, srflx)
}

func orDefault(d, otherwise time.Duration) time.Duration {
	if d > 0 {
		return d
	}
	return otherwise
}

// waitFor waits for done, at most within; false only when ctx ended first.
func waitFor(ctx context.Context, done <-chan struct{}, within time.Duration) bool {
	timer := time.NewTimer(within)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	case <-ctx.Done():
		return false
	}
	return true
}

// watchPeer ends the bridge with its peer: at once when the connection failed
// or closed, and after grace when it was disconnected and did not come back.
func watchPeer(pc *webrtc.PeerConnection, bridge *Bridge, grace time.Duration) {
	var mu sync.Mutex
	var healing *time.Timer
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		mu.Lock()
		defer mu.Unlock()
		switch state {
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			if healing != nil {
				healing.Stop()
			}
			go bridge.shut(state.String())
		case webrtc.PeerConnectionStateDisconnected:
			if healing == nil {
				healing = time.AfterFunc(grace, func() { bridge.shut("disconnected") })
			}
		case webrtc.PeerConnectionStateConnected:
			if healing != nil {
				healing.Stop()
				healing = nil
			}
		}
	})
	// The grace clock ends with the link, however it ended.
	go func() {
		<-bridge.Done()
		mu.Lock()
		if healing != nil {
			healing.Stop()
		}
		mu.Unlock()
	}()
}
