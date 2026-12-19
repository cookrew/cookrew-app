package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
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
		settle()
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

// p2SavingDesk is the P2 fixture's machine with an attach store: what it was asked to save is kept.
type p2SavingDesk struct {
	p2DeskSource
	source.Prompting
}

// deskSaver is a whole source.Prompting that answers nothing but SaveAttachment (fitSaver's).
type deskSaver struct{ *fitSaver }

func (deskSaver) ListPresets(context.Context) ([]source.Preset, error) { return nil, nil }
func (deskSaver) AnswerMenu(context.Context, string, source.MenuAnswer) (source.MenuResult, error) {
	return source.MenuResult{}, nil
}
func (deskSaver) SpeakAvailable(context.Context) (bool, error) { return false, nil }
func (deskSaver) SpeakAudio(context.Context, string, string, string) ([]byte, string, error) {
	return nil, "", nil
}
func (deskSaver) SpeakCancel(string) {}

// TestP2DropOnABrowsersPageSendsTheBytes: on the console a dropped file is only bytes, held under
// MyGo's own /mygo-drop/<n>/<name> (owner 12-03: a screenshot dropped on an agent in full reached
// it as that path). The bytes are saved on the agents' machine and the saved path is pasted.
func TestP2DropOnABrowsersPageSendsTheBytes(t *testing.T) {
	was := dropsAreBytes
	dropsAreBytes = true
	t.Cleanup(func() { dropsAreBytes = was })
	s, settle := p2Store(t)
	saver := &fitSaver{limit: 1 << 20}
	desk := s.src.(p2DeskSource)
	s.src = p2SavingDesk{p2DeskSource: desk, Prompting: deskSaver{saver}}
	shot := filepath.Join(t.TempDir(), "mygo-drop", "1", "Screenshot 12.03.png")
	if err := os.MkdirAll(filepath.Dir(shot), 0o755); err != nil {
		t.Fatal(err)
	}
	body := []byte("\x89PNG not really, but bytes all the same")
	if err := os.WriteFile(shot, body, 0o644); err != nil {
		t.Fatal(err)
	}
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	settle()
	view.Frame()
	if !view.DropFiles(500, 400, shot) {
		t.Fatal("the body did not take the drop")
	}
	view.Frame()
	want := m17BuildAttachmentPaste([]string{"/attachments/Screenshot 12.03.png"})
	typed := func() string {
		desk.mu.Lock()
		defer desk.mu.Unlock()
		return strings.Join(desk.typed, "")
	}
	deadline := time.Now().Add(2 * time.Second * testSlow)
	for !strings.Contains(typed(), want) {
		if time.Now().After(deadline) {
			t.Fatalf("not attached: typed %q", typed())
		}
		time.Sleep(20 * time.Millisecond)
		settle()
	}
	if strings.Contains(typed(), "mygo-drop") {
		t.Fatalf("the drop's own path reached the terminal: %q", typed())
	}
	if saver.name != "Screenshot 12.03.png" || string(saver.data) != string(body) {
		t.Fatalf("saved %q (%d bytes), want the dropped file's name and bytes", saver.name, len(saver.data))
	}
}
