//go:build !js

package main

import (
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// A card's cookies go into its web view's session several at once, never more
// than asked, and the answer is those set, in the order given.
func TestSetTogether(t *testing.T) {
	list := make([]source.CardCookie, 40)
	for i := range list {
		list[i] = source.CardCookie{Name: string(rune('A' + i)), Domain: "example.com", Path: "/"}
	}
	var now, most atomic.Int32
	began := time.Now()
	got := setTogether(list, 8, func(c source.CardCookie) error {
		n := now.Add(1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		time.Sleep(10 * time.Millisecond)
		now.Add(-1)
		if c.Name == "C" {
			return errors.New("refused")
		}
		return nil
	})
	if most.Load() > 8 || most.Load() < 2 {
		t.Fatalf("%d set at once, want 2..8", most.Load())
	}
	if took := time.Since(began); took > 300*time.Millisecond {
		t.Fatalf("40 sets of 10 ms took %v: one at a time", took)
	}
	if len(got) != 39 || got[0].Name != "A" || got[2].Name != "D" || got[38].Name != list[39].Name {
		t.Fatalf("answered %d cookies, first %q third %q", len(got), got[0].Name, got[2].Name)
	}
	if len(setTogether(nil, 8, func(source.CardCookie) error { return nil })) != 0 {
		t.Fatal("no cookies answered some")
	}
}
