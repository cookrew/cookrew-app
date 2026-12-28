package app

import (
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// toldBy is what conn tells its view of a paste or a drop that typed nothing.
func toldBy(conn *termConn) <-chan error {
	told := make(chan error, 1)
	conn.failed = func(err error) { told <- err }
	return told
}

// A machine that never answers: the terminal's own paste ended when the picture's time was over,
// typed nothing and said nothing, and the person waited for a path.
func TestAPasteATerminalNeverGotIsTold(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		conn, typed := givenToATerminal(newSlowSaver(0, true))
		told := toldBy(conn)
		start := time.Now()
		conn.pasteImages([][]byte{make([]byte, 16)})
		got := (<-told).Error()
		if !strings.HasPrefix(got, "pasted-image-") || !strings.HasSuffix(got, ".png did not arrive in 60 s") {
			t.Fatalf("told %q, want the picture's name and its time", got)
		}
		if took := time.Since(start); took != attachWithin(16) || len(typed) != 0 {
			t.Fatalf("told after %s, want %s; %d typed", took, attachWithin(16), len(typed))
		}
	})
}

func TestADropATerminalNeverGotIsTold(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		conn, typed := givenToATerminal(newSlowSaver(0, true))
		told := toldBy(conn)
		conn.dropFiles([]string{bytesOnly(t)})
		if got := (<-told).Error(); got != "notes.md did not arrive in 180 s" || len(typed) != 0 {
			t.Fatalf("told %q, %d typed", got, len(typed))
		}
	})
}

// A machine that takes no attachments: a paste of pictures into its terminal did nothing, silently.
func TestAMachineThatTakesNoAttachmentsSaysSo(t *testing.T) {
	conn := (*termConn)(&liveTerm{src: struct{ source.Terminals }{}})
	told := toldBy(conn)
	next := func(what string) {
		t.Helper()
		select {
		case err := <-told:
			if err != errNoAttach {
				t.Fatalf("%s told %v, want %v", what, err, errNoAttach)
			}
		case <-time.After(3 * time.Second * testSlow):
			t.Fatalf("%s told nothing", what)
		}
	}
	conn.pasteImages([][]byte{{1}})
	next("the paste")
	conn.dropFiles([]string{bytesOnly(t)})
	next("the drop")
}

// Files dropped on an agent in full said it under the head for 1.6 s, on one line, in the live look
// alone: the box's line stays, as for the paperclip's.
func TestFilesAnAgentInFullNeverGotStayInTheBox(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		src := newSlowSaver(0, true)
		updates := make(chan func(), 1)
		s := &Store{}
		s.ctx, s.src, s.update = t.Context(), src, func(fn func()) { updates <- fn }
		s.fullDropped("agent", []string{bytesOnly(t)})
		(<-updates)()
		if want := "Could not attach: notes.md did not arrive in 180 s"; s.pr.err != want || src.typedNow() != "" {
			t.Fatalf("the box says %q, want %q; typed %q", s.pr.err, want, src.typedNow())
		}
		if s.p2ClipOf("agent") != "" {
			t.Fatalf("said under the head too: %q", s.p2ClipOf("agent"))
		}
	})
}

// A shell on a desk is its terminal alone, with no box (owner 12-25): what the terminal could not take
// is said under its head, long enough to be read, and no box opens under it.
func TestAFailedDropOnAShellOnADeskIsSaidUnderItsHead(t *testing.T) {
	onEverySource(t, 1280, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		addShell(s, "sh-1", "Build box")
		s.openFull("sh-1")
		sw.settle()
		if s.term == nil || s.term.id != "sh-1" || !s.shellAlone() || s.promptShown() {
			t.Fatalf("the shell does not stand alone (alone %v, box %v): %q", s.shellAlone(), s.promptShown(), sw.tt.Texts())
		}
		was := dropsAreBytes
		dropsAreBytes = true
		t.Cleanup(func() { dropsAreBytes = was })
		(*termConn)(s.term).dropFiles([]string{filepath.Join(t.TempDir(), "gone.md")})
		waitFor(t, func() bool { sw.settle(); return s.p2ClipOf("sh-1") != "" || s.pr.err != "" })
		saveChatShot(t, sw.tt, "attach-said-shell-"+sw.kind+".png")
		if s.pr.err != "" || s.promptShown() {
			t.Fatalf("a box opened under a shell on a desk: %v (it says %q)", s.promptShown(), s.pr.err)
		}
		note := s.p2ClipOf("sh-1")
		if !strings.HasPrefix(note, "Could not attach: ") || !sw.tt.HasText(strings.ToUpper(note)) {
			t.Fatalf("under the head: %q; on the screen: %q", note, sw.tt.Texts())
		}
		// A beat of 1.6 s is over before the line is read.
		s.deep.clip.at = time.Now().Add(-2 * time.Second)
		if s.p2ClipOf("sh-1") == "" {
			t.Error("gone after two seconds")
		}
		s.deep.clip.at = time.Now().Add(-waitFailed)
		if s.p2ClipOf("sh-1") != "" {
			t.Errorf("still said after %s", waitFailed)
		}
	})
}

// A beat's note under the head is one line. What went wrong may be longer and takes the lines it needs:
// on one line it ran on past the sheet's edge.
func TestALongNoteUnderTheHeadTakesTheLinesItNeeds(t *testing.T) {
	for _, w := range []int{1280, 760} {
		s, tt, settle := chatFullWorld(t, w)
		addShell(s, "sh-1", "Build box")
		s.openFull("sh-1")
		settle()
		high := func(note string) float32 {
			t.Helper()
			settle()
			r, ok := tt.Find(note)
			if !ok {
				t.Fatalf("at %d no note %q: %q", w, note, tt.Texts())
			}
			return r.H
		}
		s.p2NoteClip("sh-1", "Nothing to paste")
		if h := high("Nothing to paste"); h != p2ClipH {
			t.Errorf("at %d a beat's note is %v high, want %v", w, h, p2ClipH)
		}
		long := "Could not attach: " + strings.Repeat("a long name ", 12) + ".png is 12.3 MB; attachments from here stop at 4.0 MB"
		s.p2NoteClipFor("sh-1", long, waitFailed)
		if h := high(long); h <= p2ClipH {
			t.Errorf("at %d the long note is %v high: one line, cut at the sheet's edge", w, h)
		}
	}
}

// What a person sees, on each way in: a file the terminal could not take stands over the box in the
// paperclip's words.
func TestAFailedDropOnATerminalStandsOverTheBox(t *testing.T) {
	for name, w := range map[string]int{"desk": 1280, "phone": 390} {
		t.Run(name, func(t *testing.T) {
			onEverySource(t, w, func(t *testing.T, sw *sourceWorld) {
				s := sw.s
				a, _ := chatTwoAgents(t, s)
				s.openFull(a.ID)
				s.look = LookLive
				sw.settle()
				if s.term == nil || s.term.id != a.ID {
					t.Fatalf("the live look opened no terminal for %q: %q", a.ID, sw.tt.Texts())
				}
				was := dropsAreBytes
				dropsAreBytes = true
				t.Cleanup(func() { dropsAreBytes = was })
				(*termConn)(s.term).dropFiles([]string{filepath.Join(t.TempDir(), "gone.md")})
				said := func() string {
					for _, text := range sw.tt.Texts() {
						if strings.HasPrefix(text, "Could not attach: ") {
							return text
						}
					}
					return ""
				}
				waitFor(t, func() bool { sw.settle(); return said() != "" })
				saveChatShot(t, sw.tt, "attach-said-"+name+"-"+sw.kind+".png")
				if got := said(); !strings.Contains(got, "gone.md") && got != "Could not attach: "+errNoAttach.Error() {
					t.Fatalf("the box says %q", got)
				}
			})
		})
	}
}
