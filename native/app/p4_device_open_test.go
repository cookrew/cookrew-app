package app

import (
	"context"
	"encoding/json"
	"image"
	"testing"
)

// TestP4PairOpensNewDevice is HeaderMore's watch row and FirstRunHints' phone
// hint on dev 0.6.109: where the desktop has New device (DesktopDeviceCreation:
// its bridge orders sandboxes), both open it on their own tile; where it has
// not, the watch's sheet and the QR sheet stand as before.
func TestP4PairOpensNewDevice(t *testing.T) {
	t.Run("with the dialog", func(t *testing.T) {
		s, _, tt, settle := runTeams(t)
		s.account.status.Username = "bob"
		if !s.p4DesktopCreation() {
			t.Fatal("a bridge that orders sandboxes has no New device")
		}
		s.update(s.p4PairWatch)
		settle()
		if s.teams.device == nil || s.teams.device.choice != "watch" || s.m13.watch != nil {
			t.Fatalf("watch row: device %+v, watch sheet %v", s.teams.device, s.m13.watch != nil)
		}
		tt.Frame()
		if !tt.HasText("New device") {
			t.Fatalf("no dialog drawn: %q", tt.Texts())
		}
		s.teams.device = nil
		s.update(s.p4PairPhone)
		settle()
		if s.teams.device == nil || s.teams.device.choice != "phone" || (s.hints != nil && s.hints.pairing) {
			t.Fatalf("phone hint: device %+v", s.teams.device)
		}
		// The console's page has its own door: never the desktop's dialog.
		s.OnConsole = true
		if s.p4DesktopCreation() {
			t.Fatal("the console took the desktop's New device")
		}
	})
	t.Run("without it", func(t *testing.T) {
		f := &watchFake{account: "password", pending: sixWordsJSON, confirm: `false`, waiting: `[]`}
		s, _, settle, _ := runWatch(t, f)
		if s.p4DesktopCreation() {
			t.Fatal("a bridge without sandboxes has New device")
		}
		s.update(s.p4PairWatch)
		settle()
		if s.m13.watch == nil || s.teams.device != nil {
			t.Fatalf("watch row: sheet %v, device %+v", s.m13.watch != nil, s.teams.device)
		}
	})
}

// p4WatchDesk is the parity desk with cloud sandboxes (P8's) and a watch to
// pair, as ref-p4.mjs · newDeviceEarly gives the renderer's bridge.
type p4WatchDesk struct{ p8DeskSource }

func (p4WatchDesk) WatchState(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"paired":false,"pending":null,"account":"password","sealed":true,"claims":0,"platform":"darwin"}`), nil
}
func (p4WatchDesk) WatchCode(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"code":"482915","expiresAt":0,"claims":0,"bases":[]}`), nil
}
func (p4WatchDesk) WatchInvite(context.Context, string) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":false}`), nil
}
func (p4WatchDesk) WatchForget(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true}`), nil
}

// TestP4MoreWatchParity is ⋯ → Apple Watch… on dev 0.6.109 (HeaderMore.tsx):
// New device, open on the watch, at the renderer's box in parity/ref/p4-morewatch.png.
// The dialog uses the same one-code pairing pane as the other device tiles.
func TestP4MoreWatchParity(t *testing.T) {
	d := p8Load(t)
	s, settle := p2Store(t)
	s.src = p4WatchDesk{p8DeskSource{p2DeskSource: s.src.(p2DeskSource), providers: d.Providers}}
	s.account.status.Username = "fp"
	s.p4PairWatch()
	if s.teams.device == nil || s.teams.device.choice != "watch" {
		t.Fatalf("the watch row did not open New device on the watch: %+v", s.teams.device)
	}
	p4Draw(t, s, settle, "morewatch", image.Rect(360, 193, 820, 567))
}
