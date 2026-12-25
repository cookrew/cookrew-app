package app

import (
	"encoding/json"
	"testing"
	"time"
)

// The idle lock hears the owner working in the window, and a lock with Touch ID on
// asks for the finger by itself.

func lockFixture(locked *bool, touches *int) *accountFixture {
	return &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		switch channel {
		case "account:status":
			return map[string]any{"username": "fixture", "locked": *locked, "unlockBy": "password", "requests": 0,
				"touchId": map[string]any{"available": true, "on": true}}
		case "account:unlockTouchId":
			*touches++
			*locked = false
			return map[string]any{"ok": true}
		case "account:requests":
			return map[string]any{"pending": []any{}, "answered": []any{}}
		case "GET /api/hitl/book":
			return map[string]any{"cutoff": 0, "rows": []any{}}
		case "GET /api/hitl/cutoff":
			return map[string]any{"cutoff": 0}
		}
		return []any{}
	}}
}

func (h *accountHarness) settle(until func() bool) {
	h.t.Helper()
	for deadline := time.Now().Add(5 * time.Second); !until(); {
		if time.Now().After(deadline) {
			h.t.Fatal("never settled")
		}
		h.step()
		h.view.Frame()
	}
}

func TestPresenceKeepsTheLockAway(t *testing.T) {
	locked, touches := false, 0
	f := lockFixture(&locked, &touches)
	h := newAccountHarness(t, f)
	h.settle(func() bool { return h.s.account.read })
	presence := func() int { f.mu.Lock(); defer f.mu.Unlock(); return f.presence }
	press := func() { h.view.Press(40, 400); h.view.Release(40, 400); h.view.Frame() }

	press()
	press() // inside presenceEvery: one ping, not two
	h.settle(func() bool { return presence() == 1 })
	h.s.presenceAt = h.s.presenceAt.Add(-presenceEvery)
	press()
	h.settle(func() bool { return presence() == 2 })

	// The lock screen's own keys are not presence.
	h.s.account.status.Locked = true
	h.s.presenceAt = time.Time{}
	h.s.pingPresence(time.Now())
	if !h.s.presenceAt.IsZero() {
		t.Error("a locked window pinged presence")
	}
}

func TestLockAsksForTheFingerItself(t *testing.T) {
	locked, touches := true, 0
	f := lockFixture(&locked, &touches)
	h := newAccountHarness(t, f)
	touched := func() int { f.mu.Lock(); defer f.mu.Unlock(); return touches }
	h.s.SetWindowFocused(false)
	h.wait("USE TOUCH ID")
	for i := 0; i < 10; i++ {
		h.step()
		h.view.Frame()
	}
	if n := touched(); n != 0 {
		t.Fatalf("a window behind others raised Touch ID %d times", n)
	}
	// Brought to the front: the sheet comes up, and a pass opens the lock with no click.
	h.s.SetWindowFocused(true)
	h.view.Frame()
	h.settle(func() bool { return !h.view.HasText("USE TOUCH ID") })
	if n := touched(); n != 1 {
		t.Fatalf("touches %d, want 1", n)
	}
}
