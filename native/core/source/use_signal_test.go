package source

import "testing"

// An agent acting on a card reaches the app on both streams: the desktop's
// use:signal, the console's use (mobile-api.ts · send("use")).
func TestUseSignalEventsAreWatched(t *testing.T) {
	for _, name := range []string{"use:signal", "use"} {
		if k, ok := watchKind(name); !ok || k != UseSignalChanged {
			t.Errorf("%s -> %v %v", name, k, ok)
		}
	}
}
