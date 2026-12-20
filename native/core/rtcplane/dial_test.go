//go:build !js

package rtcplane

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

// pionMac is a Mac's end made of pion, as much of rtc-peer.ts as a link needs:
// it answers an offer on loopback, signs the binding with its device key, names
// the link in a `ready` frame, answers pings, and serves a few paths.
type pionMac struct {
	t      *testing.T
	key    ed25519.PrivateKey
	jwk    json.RawMessage
	device string
	// opened counts bridge channels that opened on this end.
	opened atomic.Int32

	mu    sync.Mutex
	peers []*webrtc.PeerConnection
}

func newPionMac(t *testing.T) *pionMac {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	jwk, _ := json.Marshal(map[string]string{"kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(public)})
	device, ok := DeviceIDOfKey(jwk)
	if !ok {
		t.Fatal("the test key has no id")
	}
	return &pionMac{t: t, key: private, jwk: jwk, device: device}
}

// close ends every peer this Mac answered with and waits for their goroutines.
func (m *pionMac) close() {
	m.mu.Lock()
	peers := m.peers
	m.peers = nil
	m.mu.Unlock()
	for _, pc := range peers {
		_ = pc.GracefulClose()
	}
}

// bind is makeRtcBind: the two SDPs' fingerprints under the device key.
func (m *pionMac) bind(offerSDP, answerSDP string) json.RawMessage {
	message, ok := BindMessage(m.device, offerSDP, answerSDP)
	if !ok {
		m.t.Fatal("nothing to bind")
	}
	sig := base64.RawURLEncoding.EncodeToString(ed25519.Sign(m.key, []byte(message)))
	raw, _ := json.Marshal(map[string]any{"v": 1, "device": m.device, "jwk": m.jwk, "sig": sig})
	return raw
}

// knock is POST /api/rtc/offer: the answer and its binding.
func (m *pionMac) knock(_ context.Context, offer OfferBody) (Answer, error) {
	pc, err := newPeer(nil, true)
	if err != nil {
		return Answer{}, err
	}
	m.mu.Lock()
	m.peers = append(m.peers, pc)
	m.mu.Unlock()
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		if dc.Label() == BridgeLabel {
			m.serve(dc)
		}
	})
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer.SDP}); err != nil {
		return Answer{}, err
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return Answer{}, err
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		return Answer{}, err
	}
	<-gathered
	sdp := pc.LocalDescription().SDP
	return Answer{SDP: sdp, Bind: m.bind(offer.SDP, sdp)}, nil
}

// serve is the Mac's bridge on the channel (canvas-bridge.ts), for three paths.
func (m *pionMac) serve(dc *webrtc.DataChannel) {
	say := func(f Frame) { _ = dc.SendText(Encode(f)) }
	type request struct {
		open Frame
		body []byte
	}
	requests := map[string]*request{}
	dc.OnOpen(func() {
		m.opened.Add(1)
		say(Frame{T: TReady, Name: "127.0.0.1"})
	})
	dc.OnMessage(func(msg webrtc.DataChannelMessage) {
		f, ok := Decode(string(msg.Data))
		if !ok {
			return
		}
		switch f.T {
		case TPing:
			say(Frame{T: TPong, At: f.At})
		case TOpen:
			requests[f.ID] = &request{open: f}
		case TBody:
			r := requests[f.ID]
			if r == nil {
				return
			}
			raw, _ := base64.StdEncoding.DecodeString(f.Data)
			r.body = append(r.body, raw...)
			if !f.Done {
				return
			}
			delete(requests, f.ID)
			go m.respond(say, f.ID, r.open, r.body)
		}
	})
}

func (m *pionMac) respond(say func(Frame), id string, open Frame, body []byte) {
	chunk := func(raw []byte) {
		for at := 0; at < len(raw); at += BodyChunk {
			say(Frame{T: TChunk, ID: id, Data: base64.StdEncoding.EncodeToString(raw[at:min(at+BodyChunk, len(raw))])})
		}
	}
	switch {
	case open.Path == "/api/echo":
		say(Frame{T: THead, ID: id, Status: 200, Headers: map[string]string{"x-method": open.Method, "x-type": open.Headers["content-type"]}})
		chunk(body)
	case strings.HasPrefix(open.Path, "/api/slow"):
		say(Frame{T: THead, ID: id, Status: 200, Headers: map[string]string{"content-type": "text/event-stream"}})
		for _, piece := range []string{"one\n", "two\n", "three\n"} {
			time.Sleep(30 * time.Millisecond)
			chunk([]byte(piece))
		}
	case open.Path == "/api/held":
		// A stream with no end: an event stream nobody has finished with.
		say(Frame{T: THead, ID: id, Status: 200, Headers: map[string]string{"content-type": "text/event-stream"}})
		chunk([]byte("held\n"))
		return
	default:
		say(Frame{T: THead, ID: id, Status: 404, Headers: map[string]string{}})
	}
	say(Frame{T: TEnd, ID: id})
}

// settled waits for the goroutine count to come back to what it was.
func settled(t *testing.T, before int) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for runtime.NumGoroutine() > before {
		if time.Now().After(deadline) {
			buf := make([]byte, 1<<16)
			t.Fatalf("%d goroutines before, %d after:\n%s", before, runtime.NumGoroutine(), buf[:runtime.Stack(buf, true)])
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// gone waits for a link's peer to have closed, goroutines and all.
func gone(t *testing.T, b *Bridge) {
	t.Helper()
	select {
	case <-b.ch.(*peerChannel).gone:
	case <-time.After(8 * time.Second):
		t.Fatal("the peer was never closed")
	}
}

func TestDialOpensALink(t *testing.T) {
	before := runtime.NumGoroutine()
	mac := newPionMac(t)
	var knocked OfferBody
	b, err := Dial(context.Background(), Options{
		Machine: strings.ToUpper(mac.device), Stun: true, Loopback: true,
		Knock: func(ctx context.Context, offer OfferBody) (Answer, error) {
			knocked = offer
			return mac.knock(ctx, offer)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !knocked.Stun || knocked.Turn || !strings.Contains(knocked.SDP, "a=fingerprint:") || !strings.Contains(knocked.SDP, "a=candidate:") {
		t.Fatalf("the offer knocked with: stun %v turn %v\n%s", knocked.Stun, knocked.Turn, knocked.SDP)
	}
	if string(knocked.JSON()) != `{"sdp":`+mustJSON(knocked.SDP)+`,"stun":true}` {
		t.Fatalf("the body: %s", knocked.JSON())
	}
	if b.Via() != "127.0.0.1" || Classify(b.Via()) != LAN {
		t.Fatalf("via %q", b.Via())
	}

	// A body larger than several frames goes up and comes back whole.
	payload := make([]byte, 100_000)
	rand.Read(payload)
	req, _ := http.NewRequest(http.MethodPost, "https://relay.invalid/api/echo", bytes.NewReader(payload))
	req.Header.Set("content-type", "application/octet-stream")
	res, err := b.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(res.Body)
	if err != nil || !bytes.Equal(got, payload) || res.Header.Get("X-Method") != "POST" || res.Header.Get("X-Type") != "application/octet-stream" {
		t.Fatalf("echoed %d of %d bytes, %v, %v", len(got), len(payload), err, res.Header)
	}
	// A stream arrives as it is written, while another request runs beside it.
	res, err = b.Do(get(t, context.Background(), "/api/slow"))
	if err != nil {
		t.Fatal(err)
	}
	missing, err := b.Do(get(t, context.Background(), "/api/none"))
	if err != nil || missing.StatusCode != 404 {
		t.Fatalf("%v %v", missing, err)
	}
	missing.Body.Close()
	first := make([]byte, 16)
	n, err := res.Body.Read(first)
	if err != nil || string(first[:n]) != "one\n" {
		t.Fatalf("the first piece: %q, %v", first[:n], err)
	}
	rest, err := io.ReadAll(res.Body)
	if err != nil || string(rest) != "two\nthree\n" {
		t.Fatalf("the rest: %q, %v", rest, err)
	}
	if rtt, ok := b.SampleRTT(2, 10*time.Millisecond); !ok || rtt > time.Second {
		t.Fatalf("round trip %v, %v", rtt, ok)
	}

	b.Close()
	gone(t, b)
	mac.close()
	settled(t, before)
}

func mustJSON(s string) string {
	raw, _ := json.Marshal(s)
	return string(raw)
}

func TestDialSetsNoUnboundAnswer(t *testing.T) {
	before := runtime.NumGoroutine()
	mac := newPionMac(t)
	other := newPionMac(t)
	// The relay in the middle: its own fingerprint in the answer it forwards.
	swapped := func(sdp string) string {
		at := strings.Index(sdp, "a=fingerprint:sha-256 ") + len("a=fingerprint:sha-256 ")
		digit := byte('0')
		if sdp[at] == '0' {
			digit = '1'
		}
		return sdp[:at] + string(digit) + sdp[at+1:]
	}
	cases := []struct {
		name    string
		machine string
		knock   func(context.Context, OfferBody) (Answer, error)
		want    error
	}{
		{"an answer with no binding (an older Mac, or the relay)", mac.device, func(ctx context.Context, o OfferBody) (Answer, error) {
			a, err := mac.knock(ctx, o)
			return Answer{SDP: a.SDP}, err
		}, ErrNoBinding},
		{"the answer's fingerprint swapped on the way", mac.device, func(ctx context.Context, o OfferBody) (Answer, error) {
			a, err := mac.knock(ctx, o)
			return Answer{SDP: swapped(a.SDP), Bind: a.Bind}, err
		}, ErrBindNotProved},
		{"the offer's fingerprint swapped on the way", mac.device, func(ctx context.Context, o OfferBody) (Answer, error) {
			return mac.knock(ctx, OfferBody{SDP: swapped(o.SDP)})
		}, ErrBindNotProved},
		{"another machine of the account answers", mac.device, other.knock, ErrOtherMachine},
		{"a binding that names the machine, by another key", mac.device, func(ctx context.Context, o OfferBody) (Answer, error) {
			a, err := other.knock(ctx, o)
			return Answer{SDP: a.SDP, Bind: bytes.Replace(a.Bind, []byte(other.device), []byte(mac.device), 1)}, err
		}, ErrKeyNotMachine},
	}
	for _, c := range cases {
		b, err := Dial(context.Background(), Options{Machine: c.machine, Knock: c.knock, Loopback: true})
		var unbound *UnboundError
		if b != nil || !errors.As(err, &unbound) || !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", c.name, err, c.want)
		}
	}
	// The answer was never set: no channel opened on any Mac's end.
	time.Sleep(300 * time.Millisecond)
	if mac.opened.Load() != 0 || other.opened.Load() != 0 {
		t.Fatalf("a refused answer opened a channel (%d, %d)", mac.opened.Load(), other.opened.Load())
	}
	mac.close()
	other.close()
	settled(t, before)
}

func TestDialWithNoLink(t *testing.T) {
	before := runtime.NumGoroutine()
	mac := newPionMac(t)
	knocks := 0
	never := func(context.Context, OfferBody) (Answer, error) { knocks++; return Answer{}, nil }

	// No machine to hold the answer to: nothing is sent at all.
	if _, err := Dial(context.Background(), Options{Knock: never}); !errors.Is(err, ErrNoMachine) || knocks != 0 {
		t.Fatalf("%v after %d knocks", err, knocks)
	}
	// Nothing answered, or an answer with nothing in it, or one too long to be an SDP.
	refused := errors.New("503 no direct link offered")
	for name, knock := range map[string]func(context.Context, OfferBody) (Answer, error){
		"the Mac refused": func(context.Context, OfferBody) (Answer, error) { return Answer{}, refused },
		"an empty answer": never,
		"an answer past the limit": func(ctx context.Context, o OfferBody) (Answer, error) {
			a, err := mac.knock(ctx, o)
			a.SDP += strings.Repeat("a=x\r\n", SDPMax/5)
			return a, err
		},
	} {
		if _, err := Dial(context.Background(), Options{Machine: mac.device, Knock: knock, Loopback: true}); !errors.Is(err, ErrNoAnswer) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := Dial(context.Background(), Options{Machine: mac.device, Loopback: true, Knock: func(context.Context, OfferBody) (Answer, error) {
		return Answer{}, refused
	}}); !errors.Is(err, refused) {
		t.Errorf("the knock's own error is lost: %v", err)
	}
	// The caller gives up while the knock is out.
	ctx, cancel := context.WithCancel(context.Background())
	_, err := Dial(ctx, Options{Machine: mac.device, Loopback: true, Knock: func(ctx context.Context, _ OfferBody) (Answer, error) {
		cancel()
		<-ctx.Done()
		return Answer{}, ctx.Err()
	}})
	if !errors.Is(err, context.Canceled) {
		t.Errorf("a cancelled knock: %v", err)
	}
	// A bound answer whose Mac is then not there: the link never opens, and says where it stuck.
	_, err = Dial(context.Background(), Options{Machine: mac.device, Loopback: true, OpenTimeout: 400 * time.Millisecond,
		Knock: func(ctx context.Context, o OfferBody) (Answer, error) {
			a, err := mac.knock(ctx, o)
			mac.close()
			return a, err
		}})
	if !errors.Is(err, ErrNeverOpened) || !strings.Contains(err.Error(), "host,") {
		t.Errorf("a Mac that went away: %v", err)
	}
	mac.close()
	settled(t, before)
}

func TestDialedLinkEndsWithTheMac(t *testing.T) {
	before := runtime.NumGoroutine()
	mac := newPionMac(t)
	b, err := Dial(context.Background(), Options{Machine: mac.device, Knock: mac.knock, Loopback: true})
	if err != nil {
		t.Fatal(err)
	}
	res, err := b.Do(get(t, context.Background(), "/api/held"))
	if err != nil {
		t.Fatal(err)
	}
	mac.close()
	select {
	case <-b.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("the link outlived the Mac")
	}
	if _, err := io.ReadAll(res.Body); !errors.Is(err, ErrClosed) {
		t.Fatalf("the stream cut short read as %v", err)
	}
	if _, err := b.Do(get(t, context.Background(), "/api/echo")); !errors.Is(err, ErrClosed) {
		t.Fatalf("%v", err)
	}
	gone(t, b)
	settled(t, before)
}
