package app

import (
	"context"
	"encoding/json"
	"image"
	"testing"
)

// The watch pairing sheet and its six words against the renderer
// (parity/ref-p5-shots.mjs · watch-*): the same bridge answers, the same
// stages, a code with five minutes left.
//
//	go test ./app -run P5WatchParity -v

// p5WatchSource is the reference page's watch bridge (ref-p5-shots.mjs · watchEarly).
type p5WatchSource struct{ p2DeskSource }

func (p5WatchSource) WatchState(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"paired":false,"pending":null,"account":"password","sealed":true,"claims":0,"platform":"darwin"}`), nil
}
func (p5WatchSource) WatchCode(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`null`), nil
}
func (p5WatchSource) WatchInvite(context.Context, string) (json.RawMessage, error) {
	return json.RawMessage(`null`), nil
}
func (p5WatchSource) WatchForget(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`true`), nil
}

// p5FiveMinutes is an expiry the countdown reads as 5:00 for the next 0.3 s.
func p5FiveMinutes() float64 { return nowMs() + 299_700 }

func p5WatchStore(t *testing.T, p *watchPair) *Store {
	t.Helper()
	s, settle := p5Store(t)
	s.src = p5WatchSource{s.src.(p2DeskSource)}
	s.stop = StopWorkspaces
	s.m13.watch = p
	settle()
	return s
}

func TestP5WatchParity(t *testing.T) {
	opened := func(account string) *watchStateView {
		return &watchStateView{Account: account, Sealed: true, Platform: "darwin"}
	}
	t.Run("ask", func(t *testing.T) {
		s := p5WatchStore(t, &watchPair{stage: "ask", opened: opened("password")})
		p5Shot(t, "watch-ask", s, 1180, 760, image.Rect(380, 255, 800, 504), 4.5, 0.06)
	})
	t.Run("code", func(t *testing.T) {
		s := p5WatchStore(t, &watchPair{stage: "code", opened: opened("passwordless"), code: "KQ7M-2XPD", expiresAt: p5FiveMinutes()})
		p5Shot(t, "watch-code", s, 1180, 760, image.Rect(380, 307, 800, 453), 4.5, 0.06)
	})
	t.Run("digits", func(t *testing.T) {
		code := &watchCodeView{Code: "482915", ExpiresAt: p5FiveMinutes(), Bases: []watchCodeBase{{Kind: "lan", URL: "http://192.168.1.20:8639"}}}
		s := p5WatchStore(t, &watchPair{stage: "digits", opened: opened("password"), digits: code, expiresAt: code.ExpiresAt})
		p5Shot(t, "watch-digits", s, 1180, 760, image.Rect(380, 300, 800, 461), 4.5, 0.06)
	})
	t.Run("done", func(t *testing.T) {
		s := p5WatchStore(t, &watchPair{stage: "done", opened: opened("passwordless")})
		s.m13.seal.pending = []pendingWatchKey{{DeviceID: "w1", X: "x1", Words: []string{"amber", "canyon", "lantern", "meadow", "quartz", "harbor"}}}
		p5Shot(t, "watch-done", s, 1180, 760, image.Rect(380, 254, 800, 506), 4.5, 0.06)
	})
}

func TestP5SealPeerParity(t *testing.T) {
	peer := waitingPeer{DeviceID: "d7f3a9c2e41b", Mine: []string{"copper", "willow", "saddle", "orbit", "thistle", "gravel"},
		Theirs: []string{"falcon", "ember", "nectar", "lagoon", "pewter", "meadow"}}
	t.Run("words", func(t *testing.T) {
		s := p5WatchStore(t, nil)
		s.m13.peers = peerSealState{waiting: []waitingPeer{peer}, started: true}
		p5Shot(t, "peer-words", s, 1180, 760, image.Rect(380, 179, 800, 581), 4.5, 0.06)
	})
	t.Run("failed", func(t *testing.T) {
		s := p5WatchStore(t, nil)
		s.m13.peers = peerSealState{waiting: []waitingPeer{peer}, failed: true, started: true}
		p5Shot(t, "peer-failed", s, 1180, 760, image.Rect(380, 290, 800, 470), 4.5, 0.06)
	})
}
