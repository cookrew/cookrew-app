//go:build !js && !windows

package daemon

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// heardFeed is what one follower of a machine was told, in order.
type heardFeed struct {
	mu      sync.Mutex
	changes []source.Change
}

func (h *heardFeed) take(c source.Change) {
	h.mu.Lock()
	h.changes = append(h.changes, source.Change{Kind: c.Kind, Payload: append(json.RawMessage(nil), c.Payload...)})
	h.mu.Unlock()
}

// has says whether a change of the kind was heard whose payload passes.
func (h *heardFeed) has(kind source.Kind, pass func(json.RawMessage) bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, c := range h.changes {
		if c.Kind == kind && (pass == nil || pass(c.Payload)) {
			return true
		}
	}
	return false
}

// TestRealCookrewdTheTwoFeeds: what happens on a machine is told to its own window and to a
// paired device as it happens, on a real daemon. A card made, a read mark written by either,
// and a Magpie switch moved are each heard by both: a device was told none of the event log's
// new rows before, so its bar did not follow, and a mark made at the window did not reach it.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run TheTwoFeeds -v
func TestRealCookrewdTheTwoFeeds(t *testing.T) {
	const port = 18719
	owner, ctx, base := ownDoorDaemon(t, port)
	device := pairedDevice(t, base, port)
	window, phone := &heardFeed{}, &heardFeed{}
	go owner.Follow(ctx, window.take)
	go device.Follow(ctx, phone.take)
	// Both streams are open once each has heard its link.
	until := func(what string, ok func() bool) {
		t.Helper()
		for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
			if ok() {
				return
			}
		}
		t.Errorf("%s: not heard in 15 s", what)
	}
	until("the device's stream opening", func() bool { return phone.has(source.LinkChanged, nil) })
	time.Sleep(500 * time.Millisecond)

	event := func(typ, entity string) func(json.RawMessage) bool {
		return func(raw json.RawMessage) bool {
			var e struct{ Type, EntityID string }
			return json.Unmarshal(raw, &e) == nil && e.Type == typ && (entity == "" || e.EntityID == entity)
		}
	}
	both := func(what string, kind source.Kind, pass func(json.RawMessage) bool) {
		t.Helper()
		until(what+", at the window", func() bool { return window.has(kind, pass) })
		until(what+", on a device", func() bool { return phone.has(kind, pass) })
	}

	// A card made at the window: a new row of the event log, told to both.
	raw, err := owner.CreateTerminal(ctx, map[string]any{"name": "Feed one", "preset": "Shell", "command": ""})
	card := readAs[struct{ ID string }](t, raw, err)
	both("a card made", source.EventLogged, event("terminal.created", card.ID))

	// A read mark written at the window reaches the device, and one written by the device
	// reaches the window: the book of what was looked at is one, as it happens.
	mark := func(by interface {
		HitlMarks(context.Context, []map[string]any) error
	}, id string) {
		t.Helper()
		if err := by.HitlMarks(ctx, []map[string]any{{"kind": "read", "what": "item", "id": id, "at": time.Now().UnixMilli()}}); err != nil {
			t.Fatalf("a read mark: %v", err)
		}
	}
	mark(owner, "feed-item-window")
	both("a read mark made at the window", source.EventLogged, event("hitl.read", "feed-item-window"))
	mark(device, "feed-item-device")
	both("a read mark made by a device", source.EventLogged, event("hitl.read", "feed-item-device"))

	// A Magpie switch moved at the window, then back by the device: both are told the values.
	live, err := owner.MagpieLive(ctx)
	if err != nil || live == nil || live.Values == nil {
		t.Fatalf("the Magpie switches: %+v %v", live, err)
	}
	was := live.Values.MagpieRemote
	values := func(remote bool) func(json.RawMessage) bool {
		return func(raw json.RawMessage) bool {
			var v source.MagpieValues
			return json.Unmarshal(raw, &v) == nil && v.MagpieRemote == remote
		}
	}
	if err := owner.SetMagpieLive(ctx, "magpieRemote", !was); err != nil {
		t.Fatalf("a Magpie switch moved at the window: %v", err)
	}
	both("a Magpie switch moved at the window", source.MagpieLiveChanged, values(!was))
	if err := device.SetMagpieLive(ctx, "magpieRemote", was); err != nil {
		t.Fatalf("a Magpie switch moved by a device: %v", err)
	}
	both("a Magpie switch moved by a device", source.MagpieLiveChanged, values(was))
}
