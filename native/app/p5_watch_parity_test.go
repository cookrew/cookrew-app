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

// p5MoreSource is the menu's reference bridge (ref-p5-shots.mjs · moreEarly): the
// shell's, with a watch paired.
type p5MoreSource struct{ shellParitySource }

func (p5MoreSource) WatchState(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"paired":true,"pending":null,"account":"password","sealed":true,"claims":1,"platform":"darwin"}`), nil
}
func (p5MoreSource) WatchCode(context.Context) (json.RawMessage, error)           { return nil, nil }
func (p5MoreSource) WatchInvite(context.Context, string) (json.RawMessage, error) { return nil, nil }
func (p5MoreSource) WatchForget(context.Context) (json.RawMessage, error)         { return nil, nil }

// The ⋯ rows the bridge backs: the watch's two, the update found and the check,
// usage data (parity/ref/p5-more-rows.png; the relay is sealed only, with no row, since 2026-12-08;
// no Workspaces… or Agent light since 12-18, so every band sits 64 higher). Each row's band is held
// to the budget by itself, so the menu's average cannot hide one.
func TestP5MoreRowsParity(t *testing.T) {
	s := shellParityStore(t)
	s.ctx = context.Background()
	s.src = p5MoreSource{s.src.(shellParitySource)}
	s.m13.row = watchRowState{read: true, paired: true, platform: "darwin"}
	s.shell.update = &UpdateStatus{On: true, Install: "page", Available: &UpdateRelease{Version: "0.7.0", URL: "https://github.com/cookrew/cookrew-app/releases/tag/v0.7.0"}}
	s.moreOpen = true
	for _, band := range []struct {
		name   string
		y0, y1 int
	}{{"more-rows", 40, 593}, {"watch-row", 214, 278}, {"update-row", 310, 452}, {"telemetry-row", 452, 593}} {
		p5Shot(t, "more-rows", s, 1180, 1100, image.Rect(905, band.y0, 1170, band.y1), 4.5, 0.06)
		_ = band.name
	}
}
