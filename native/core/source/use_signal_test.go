package source

import "testing"

// An agent's action on a card reaches the app on either line: the desktop's
// owner link names it use:signal, the console's stream "use".
func TestUseSignalReachesTheStore(t *testing.T) {
	for _, name := range []string{"use:signal", "use"} {
		if k, ok := watchKind(name); !ok || k != UseSignalChanged {
			t.Fatalf("%s: got %q %v, want the use signal", name, k, ok)
		}
	}
}
