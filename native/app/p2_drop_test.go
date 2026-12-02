package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// p2Typed is what the fixture's terminal has been sent, for id.
func p2Typed(s *Store, id string) string {
	src := s.src.(p2DeskSource).accountSource
	src.mu.Lock()
	defer src.mu.Unlock()
	var out []string
	for _, k := range src.typed {
		if after, ok := strings.CutPrefix(k, id+":"); ok {
			out = append(out, after)
		}
	}
	return strings.Join(out, "")
}

// TestP2DropAttaches: files dropped on an agent's full view go to its terminal
// as attachments (TerminalOverlay · onDrop → attachFilesToTerminal); a session
// served elsewhere keeps them here.
func TestP2DropAttaches(t *testing.T) {
	s, settle := p2Store(t)
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	settle()
	view.Frame()
	if !view.DropFiles(500, 400, "/tmp/release notes.txt") {
		t.Fatal("the body did not take the drop")
	}
	view.Frame()
	want := m17BuildAttachmentPaste([]string{"/tmp/release notes.txt"})
	deadline := time.Now().Add(2 * time.Second * testSlow)
	for !strings.Contains(p2Typed(s, "rr-reviewer"), want) {
		if time.Now().After(deadline) {
			t.Fatalf("not attached: typed %q", p2Typed(s, "rr-reviewer"))
		}
		time.Sleep(20 * time.Millisecond)
	}

	s.itemCard("rr-reviewer").ServedSession = json.RawMessage(`{"slug":"release-crew","openedAt":1795638240000}`)
	before := p2Typed(s, "rr-reviewer")
	view.Frame()
	view.DropFiles(500, 400, "/tmp/other.txt")
	view.Frame()
	time.Sleep(100 * time.Millisecond * testSlow)
	if got := p2Typed(s, "rr-reviewer"); got != before {
		t.Fatalf("a served session took the drop: %q", got)
	}
}
