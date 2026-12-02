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

// daemonDiagnostics keeps known fixed messages. Other log lines may include
// arbitrary prompts or output, so preserve only their position in the tail.
func daemonDiagnostics(tail string) string {
	if tail == "" {
		return ""
	}
	lines := strings.Split(tail, "\n")
	lines = lines[max(0, len(lines)-logTailLines):]
	for i, line := range lines {
		switch line {
		case "[cookrewd] the owner stopped reading: closing the owner link",
			"[cookrewd] owner sent a line that is not a frame; ignored", "":
		default:
			lines[i] = "[log line omitted]"
		}
	}
	return strings.Join(lines, "\n")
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
