package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// M17 · AttachButton.tsx and shared/attach.ts · buildAttachmentPaste: a dropped
// or picked file becomes an absolute path pasted into the terminal
// (Terminal.app-style), so the agent reads the file itself. One bracketed-paste
// chunk, escaped, with a trailing space — what agent TUIs expect from a drag-in
// and what keeps them from reading the path as keystrokes.

// m17BuildAttachmentPaste is attach.ts · buildAttachmentPaste.
func m17BuildAttachmentPaste(paths []string) string {
	if len(paths) == 0 {
		return ""
	}
	quoted := make([]string, 0, len(paths))
	for _, p := range paths {
		if p == "" {
			continue
		}
		quoted = append(quoted, shellQuotePath(p))
	}
	if len(quoted) == 0 {
		return ""
	}
	return "\x1b[200~" + strings.Join(quoted, " ") + " \x1b[201~"
}

// saveClipboardImages is clipboard-image.ts · saveClipboardImages: each picture saved through
// the attach store under its pasted-image name (a stamp, -i past one), in order; any refusal
// refuses the lot.
func saveClipboardImages(ctx context.Context, pr source.Prompting, images [][]byte, stamp string) ([]string, error) {
	if pr == nil {
		return nil, errNoAttach
	}
	var paths []string
	for i, b := range images {
		st := stamp
		if len(images) > 1 {
			st += "-" + strconv.Itoa(i+1)
		}
		p, err := saveAttachment(ctx, pr, imageAttachmentName("image/png", st), b)
		if err != nil {
			return nil, err
		}
		paths = append(paths, p)
	}
	return paths, nil
}

// pasteImages is AttachButton.tsx · pasteClipboardImages for the terminal's own paste: the
// pictures saved, then their paths pasted as one bracketed paste.
func (t *termConn) pasteImages(images [][]byte) {
	if len(images) == 0 {
		return
	}
	pr, _ := t.src.(source.Prompting)
	stamp := strconv.FormatInt(time.Now().UnixMilli(), 10)
	go func() {
		// No time for the paste as a whole: each picture has what its bytes need (attachWithin).
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		paths, err := saveClipboardImages(ctx, pr, images, stamp)
		if err != nil {
			t.couldNot(err)
			return
		}
		if paste := m17BuildAttachmentPaste(paths); paste != "" {
			t.input(paste)
		}
	}()
}

// isTemporaryDrop is dropped-files.ts · isTemporaryDrop: a file macOS hands over for the drag
// alone (a screenshot's thumbnail), gone before an agent could read it.
func isTemporaryDrop(path string) bool { return strings.Contains(path, "/TemporaryItems/") }

// dropsAreBytes says a dropped file's path means nothing to the agents' machine, so its bytes
// are sent: the console in a browser, and a phone, whose app reaches its Mac over the relay and
// holds its drops (from the gallery, a browser, Files) as copies of its own. A var for tests.
var dropsAreBytes = goosDropsAreBytes(runtime.GOOS)

func goosDropsAreBytes(goos string) bool { return goos == "js" || goos == "android" || goos == "ios" }

// pathsForDropped is dropped-files.ts · pathsForFiles: a dropped file the agents' machine can
// read where it lies keeps its path; a temporary one — and every one on a browser's page,
// whose files are only bytes (remote) — is saved through the attach store under its own name.
// Any refusal refuses the lot.
func pathsForDropped(ctx context.Context, pr source.Prompting, paths []string, remote bool) ([]string, error) {
	out := make([]string, len(paths))
	for i, p := range paths {
		if !remote && !isTemporaryDrop(p) {
			out[i] = p
			continue
		}
		if pr == nil {
			return nil, errNoAttach
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		name := filepath.Base(p)
		if name == "" || name == "." || name == "/" {
			name = "file"
		}
		if out[i], err = saveAttachment(ctx, pr, name, b); err != nil {
			return nil, err
		}
	}
	return out, nil
}

var errNoAttach = errors.New("this machine takes no attachments")

// fullDropped is TerminalOverlay · onDrop → attachFilesToTerminal for an agent in full: the files,
// as pathsForDropped has them, pasted into its terminal as one bracketed paste. On a browser's
// page a dropped file is only bytes (/mygo-drop/…, MyGo's own name for them): they are saved on
// the agents' machine first, so the agent reads the file and not a path it cannot open.
func (s *Store) fullDropped(id string, files []string) {
	pr, _ := s.src.(source.Prompting)
	remote := dropsAreBytes
	// No time for the drop as a whole: each file has what its bytes need (attachWithin).
	go func() {
		ctx, cancel := context.WithCancel(s.ctx)
		defer cancel()
		got, err := pathsForDropped(ctx, pr, files, remote)
		s.update(func() {
			if err != nil {
				s.couldNotAttach(err)
				return
			}
			if paste := m17BuildAttachmentPaste(got); paste != "" {
				s.noteInput(id)
				s.typeKeys(id, paste)
			}
		})
	}()
}

// dropFiles is AttachButton.tsx · attachFilesToTerminal for this terminal: the files' paths,
// as pathsForDropped has them, pasted as one bracketed paste.
func (t *termConn) dropFiles(paths []string) {
	pr, _ := t.src.(source.Prompting)
	remote := dropsAreBytes
	go func() {
		// As fullDropped: the drop has no time of its own.
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		got, err := pathsForDropped(ctx, pr, paths, remote)
		if err != nil {
			t.couldNot(err)
			return
		}
		if paste := m17BuildAttachmentPaste(got); paste != "" {
			t.input(paste)
		}
	}()
}

// couldNot tells the view why a paste or a drop typed nothing, from the goroutine that tried. The React
// terminal wrote it to the console, which no person reads: on a line that carried nothing they waited
// for a path that never came.
func (t *termConn) couldNot(err error) {
	if t.failed != nil {
		t.failed(err)
	}
}

// couldNotAttach says why files given to a terminal were not typed into it, where the paperclip's
// failure is said (attachInto): the box's line, which stays until it is closed. The note under the head
// was one line for 1.6 s, drawn in the live look alone; the failure may come minutes after the give.
// A shell on a desk has no box, and the line would open one under its terminal (shell_card.go ·
// shellAlone): there it is said under the head, for as long as a refused answer's line stays.
func (s *Store) couldNotAttach(err error) {
	text := "Could not attach: " + err.Error()
	if s.shellAlone() {
		s.p2NoteClipFor(s.full, text, waitFailed)
		return
	}
	s.promptError(text)
}
