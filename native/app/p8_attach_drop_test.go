package app

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// AttachButton.tsx · attachFilesToTerminal: files dropped on an agent's live terminal go in as
// their quoted paths, one bracketed paste the agent reads them from.
func TestFilesDroppedOnTheTerminal(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no crew")
		}
	}
	s.openFull("rr-reviewer")
	s.look = LookLive
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	tt.Frame()
	if !tt.DropFiles(400, 300, "/tmp/My File.png", "/tmp/notes.md") {
		t.Fatal("the terminal took no files")
	}
	tt.Frame()
	want := "rr-reviewer:\x1b[200~/tmp/My\\ File.png /tmp/notes.md \x1b[201~"
	deadline := time.Now().Add(5 * time.Second * testSlow)
	for !strings.Contains(src.typedNow(), want) {
		if time.Now().After(deadline) {
			t.Fatalf("typed %q, want %q", src.typedNow(), want)
		}
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// AttachButton.tsx · pasteClipboardImages: ⌘V with a picture on the clipboard, in the agent's own
// terminal, saves it on the agent's machine and pastes its path; words still paste as words.
func TestPicturePastedInTheTerminal(t *testing.T) {
	src := &promptSource{accountSource: &accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no crew")
		}
	}
	s.openFull("rr-reviewer")
	s.look = LookLive
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	tt.Click("Reviewer's terminal")
	tt.Frame()
	wait := func(want string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second * testSlow)
		for !strings.Contains(src.typedNow(), want) {
			if time.Now().After(deadline) {
				t.Fatalf("typed %q, want %q", src.typedNow(), want)
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			}
			tt.Frame()
		}
	}
	png := []byte("\x89PNG\r\n\x1a\nnot really")
	tt.SetClipboardData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, png))))
	tt.Key(ui.Cmd, ui.KeyV)
	wait("rr-reviewer:\x1b[200~/tmp/att/pasted-image-")
	if strings.Contains(src.typedNow(), "not really") {
		t.Fatalf("the picture's bytes went in as words: %q", src.typedNow())
	}
}

type savedAttachments struct {
	saved map[string][]byte
	fail  bool
}

func (a *savedAttachments) SaveAttachment(_ context.Context, name string, b []byte) (string, error) {
	if a.fail {
		return "", errNoAttach
	}
	if a.saved == nil {
		a.saved = map[string][]byte{}
	}
	a.saved[name] = b
	return "/att/" + name, nil
}

// dropped-files.ts · pathsForFiles: a browser page's files are only bytes, all saved; the desktop's
// keep their paths but for a temporary one; any refusal refuses the lot.
func TestPathsForDropped(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows paths in the prompt box: a dropped file is escaped as Terminal.app escapes (C:\\Users\\… doubled), a C:\\ picture is no picture token, and macOS TemporaryItems drags do not exist — as the Electron Windows build (shared/attach.ts); native/FEATURE-GAPS.md W-P1")
	}
	dir := filepath.Join(t.TempDir(), "TemporaryItems")
	os.MkdirAll(dir, 0o755)
	tmp, kept := filepath.Join(dir, "Shot 1.png"), filepath.Join(t.TempDir(), "notes.md")
	os.WriteFile(tmp, []byte("shot"), 0o644)
	os.WriteFile(kept, []byte("notes"), 0o644)
	a := &savedAttachments{}
	got, err := pathsForDropped(context.Background(), promptingOf(a), []string{kept, tmp}, false)
	if err != nil || got[0] != kept || got[1] != "/att/Shot 1.png" || string(a.saved["Shot 1.png"]) != "shot" || len(a.saved) != 1 {
		t.Fatalf("desktop: %q %v, saved %q", got, err, a.saved)
	}
	a = &savedAttachments{}
	got, err = pathsForDropped(context.Background(), promptingOf(a), []string{kept, tmp}, true)
	if err != nil || got[0] != "/att/notes.md" || got[1] != "/att/Shot 1.png" || string(a.saved["notes.md"]) != "notes" {
		t.Fatalf("browser: %q %v, saved %q", got, err, a.saved)
	}
	if got, err := pathsForDropped(context.Background(), promptingOf(&savedAttachments{fail: true}), []string{kept, tmp}, true); err == nil {
		t.Fatalf("a refusal pasted %q", got)
	}
}

// promptingOf is a source.Prompting whose only part in use is SaveAttachment.
type attachOnly struct {
	source.Prompting
	a *savedAttachments
}

func (p attachOnly) SaveAttachment(ctx context.Context, name string, b []byte) (string, error) {
	return p.a.SaveAttachment(ctx, name, b)
}

func promptingOf(a *savedAttachments) source.Prompting { return attachOnly{a: a} }

// The browser's grid terminal takes a drop too (in a page, MyGo hands it the files' bytes at
// virtual paths): pasted as the paths pathsForDropped gives.
func TestGridTakesADrop(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	keys := make(chan termKeys, 64)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	lt := openTermWith(ctx, src, "t1", InkOf("ink", false), "ink", time.Time{}, keys, func() {},
		func(conn *termConn, th *TermThemeT, wake func()) (screen, error) { return newGrid(conn, th, wake), nil })
	defer lt.Close()
	view := ui.NewTester(func(c *ui.Context) { lt.Scr.View(c, "term") }, 900, 500)
	view.Frame()
	if !view.DropFiles(300, 200, "/tmp/a b.txt") {
		t.Fatal("the grid took no files")
	}
	view.Frame()
	want := "\x1b[200~/tmp/a\\ b.txt \x1b[201~"
	deadline := time.After(5 * time.Second * testSlow)
	for {
		select {
		case k := <-keys:
			if k.id == "t1" && k.data == want {
				return
			}
		case <-deadline:
			t.Fatalf("no paste %q", want)
		}
	}
}
