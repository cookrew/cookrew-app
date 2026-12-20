package console

import (
	"context"
	"errors"
	"testing"
	"time"
)

// A RENEWAL THAT FAILS DOES NOT SILENCE A READ (QA 0.8.214): a token inside the renewal window whose
// renewal cannot be had just now is still the one used, as the machine list uses it; Fresh alone
// gave "" and a member's rooms were never asked.
func TestSessionUsableKeepsTheHeldTokenWhenRenewalFails(t *testing.T) {
	now := time.UnixMilli(1_800_000_000_000)
	s := NewSession(SessionDeps{
		Kept: &MemKV{}, Pending: &MemKV{},
		Device: func(context.Context) (Device, error) { return nil, errors.New("no key just now") },
		Now:    func() time.Time { return now },
	})
	s.mu.Lock()
	s.held = &held{Token: "tok-1", Exp: float64(now.Add(2 * time.Minute).UnixMilli()), Username: "qa-b", DeviceID: "d-1"}
	s.mu.Unlock()
	if got := s.Fresh(context.Background()); got != "" {
		t.Fatalf("the failed renewal gave %q", got)
	}
	if got := s.Usable(context.Background()); got != "tok-1" {
		t.Fatalf("Usable gave %q, want the held token", got)
	}
	// A token past its life is not used.
	s.mu.Lock()
	s.held.Exp = float64(now.Add(time.Second).UnixMilli())
	s.mu.Unlock()
	if got := s.Usable(context.Background()); got != "" {
		t.Fatalf("a dead token was used: %q", got)
	}
}
