//go:build !js

package crash

import (
	"strings"
	"sync"
)

// Tail keeps the last lines written to it: the daemon's log, teed (an io.Writer
// beside the app's own stdout/stderr), for the report of its exit.
type Tail struct {
	Lines   int
	mu      sync.Mutex
	partial string
	lines   []string
}

func (t *Tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	keep := t.Lines
	if keep <= 0 {
		keep = logTailLines
	}
	text := t.partial + string(p)
	parts := strings.Split(text, "\n")
	t.partial = parts[len(parts)-1]
	if len(t.partial) > 4096 {
		t.partial = t.partial[len(t.partial)-4096:]
	}
	t.lines = append(t.lines, parts[:len(parts)-1]...)
	if over := len(t.lines) - keep; over > 0 {
		t.lines = append([]string(nil), t.lines[over:]...)
	}
	return len(p), nil
}

// String is the kept lines (and an unfinished last one).
func (t *Tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := strings.Join(t.lines, "\n")
	if t.partial != "" {
		if out != "" {
			out += "\n"
		}
		out += t.partial
	}
	return out
}
