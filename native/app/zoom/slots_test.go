package zoom

import (
	"reflect"
	"testing"
)

// The same cases as tests/crew-slots.test.ts and crew-slots-machine.test.ts: the Go app lays the crew out as the web does.
func TestWithSlots(t *testing.T) {
	ids := []string{"a", "b", "c"}
	at := map[string]Pos{"a": {X: 0}, "b": {X: 1}, "c": {X: 2}}
	if got := WithSlots(ids, at, map[string]string{"a": "c", "c": "a"}); !reflect.DeepEqual(got, map[string]Pos{"a": {X: 2}, "b": {X: 1}, "c": {X: 0}}) {
		t.Fatalf("swap: %v", got)
	}
	// Its partner gone: the one left goes to a place left free, never two on one place.
	got := WithSlots(ids, at, map[string]string{"a": "gone", "gone": "a", "b": "a"})
	seen := map[float64]bool{}
	for _, p := range got {
		if seen[p.X] {
			t.Fatalf("two agents on one place: %v", got)
		}
		seen[p.X] = true
	}
	if got["b"].X != 0 {
		t.Fatalf("b should stand at a's place: %v", got)
	}
	if got := WithSlots(ids, at, nil); !reflect.DeepEqual(got, at) {
		t.Fatalf("no swaps moved someone: %v", got)
	}
}

func TestSwapped(t *testing.T) {
	s := Swapped(nil, "a", "b")
	if !reflect.DeepEqual(s, map[string]string{"a": "b", "b": "a"}) {
		t.Fatalf("%v", s)
	}
	if back := Swapped(s, "a", "b"); len(back) != 0 {
		t.Fatalf("swapped back is no swap: %v", back)
	}
	// Chained: b (at a's place) swaps with c.
	if got := Swapped(s, "b", "c"); !reflect.DeepEqual(got, map[string]string{"a": "b", "b": "c", "c": "a"}) {
		t.Fatalf("chain: %v", got)
	}
}
