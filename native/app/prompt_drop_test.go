package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// promptDropWorld is the fixture's crew in a Tester, with the store's updates pumped by hand.
type promptDropWorld struct {
	src  *promptSource
	s    *Store
	tt   *ui.Tester
	pump func(what string, ready func() bool)
}

func newPromptDropWorld(t *testing.T) *promptDropWorld {
	t.Helper()
	return newPromptDropWorldOn(t, func(p *promptSource) source.Source { return p })
}

// newPromptDropWorldOn is the same world on the source wrap makes of the fixture (one that reads pictures, say).
func newPromptDropWorldOn(t *testing.T, wrap func(*promptSource) source.Source) *promptDropWorld {
	t.Helper()
	return newPromptDropWorldSized(t, wrap, 1180, 760)
}

// newPromptDropWorldSized is the same world in a window w×h (390×844: a phone).
func newPromptDropWorldSized(t *testing.T, wrap func(*promptSource) source.Source, width, height int) *promptDropWorld {
	t.Helper()
	src := &promptSource{accountSource: &accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second*testSlow)
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, wrap(src), func(fn func()) { updates <- fn })
	pump := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s (the terminal was sent %q)", what, src.typedNow())
			}
		}
	}
	pump("the crew", func() bool {
		return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.Activity) > 0
	})
	tt := ui.NewTester(s.View, width, height)
	tt.Frame()
	tt.Frame()
	return &promptDropWorld{src: src, s: s, tt: tt, pump: pump}
}

// centre is the middle of the element showing (or labelled) label.
func (w *promptDropWorld) centre(t *testing.T, label string) (float32, float32) {
	t.Helper()
	r, ok := w.tt.Find(label)
	if !ok {
		t.Fatalf("no %q on screen: %q", label, w.tt.Texts())
	}
	return r.X + r.W/2, r.Y + r.H/2
}

// A screenshot dropped on the open box goes into its draft as the paperclip's picks do
// (drop-zone.ts · useDropZone → use-prompt-attach.ts · dropFiles): a picture rides at the end,
// out of the words, another file goes in as its path, and a file macOS hands over only for the
// drag (a screenshot's thumbnail) is saved first. The agent's terminal under the box gets none.
func TestFilesDroppedOnThePromptBox(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows paths in the prompt box: a dropped file is escaped as Terminal.app escapes (C:\\Users\\… doubled), a C:\\ picture is no picture token, and macOS TemporaryItems drags do not exist — as the Electron Windows build (shared/attach.ts); native/FEATURE-GAPS.md W-P1")
	}
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	if err := tt.Click("Open Reviewer in full"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	tmp := filepath.Join(t.TempDir(), "TemporaryItems")
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		t.Fatal(err)
	}
	thumb := filepath.Join(tmp, "Screenshot 1.png")
	if err := os.WriteFile(thumb, []byte("\x89PNG\r\n\x1a\nx"), 0o644); err != nil {
		t.Fatal(err)
	}
	x, y := w.centre(t, "Prompt Reviewer")
	if !tt.DropFiles(x, y, "/tmp/My Shot.png", "/tmp/notes.md", thumb) {
		t.Fatal("the box took no files")
	}
	draft := s.draftOf("rr-reviewer")
	w.pump("the dropped paths in the draft", func() bool {
		tt.Frame()
		return strings.Contains(*draft, `/tmp/att/Screenshot\ 1.png`)
	})
	// The paperclip's own draft for the same picks (withAttached, checked against the TS).
	if want := withAttached("", []string{"/tmp/My Shot.png", "/tmp/notes.md", "/tmp/att/Screenshot 1.png"}); *draft != want {
		t.Fatalf("draft %q, want %q", *draft, want)
	}
	if s.pr.shown != "/tmp/notes.md " {
		t.Errorf("the box shows %q: the pictures ride out of the words", s.pr.shown)
	}
	if !tt.HasText("My Shot.png") || !tt.HasText("Screenshot 1.png") {
		t.Errorf("the pictures' chips: %q", tt.Texts())
	}
	// The draft's words go on the agent's line (live_line.go), the file's path among them; the
	// drop itself, pictures and all, never goes to the terminal under the box as a paste.
	if typed := w.src.typedNow(); strings.Contains(typed, "Shot") || strings.Contains(typed, "\x1b[200~") {
		t.Errorf("the drop went to the terminal under the box too: %q", typed)
	}
	// A file held over the box: the transcripts view's cue over the box alone.
	s.pr.dropHeld = true
	tt.Frame()
	if !tt.HasText("DROP TO ATTACH") {
		t.Errorf("no drop cue over the box: %q", tt.Texts())
	}
	s.pr.dropHeld = false
	tt.Frame()
	if tt.HasText("DROP TO ATTACH") {
		t.Error("the cue stayed after the drag left")
	}
}

// A file dropped on the folded face opens the box with it attached (GlobalPrompt.tsx · useDropOn
// on the folded face), in the draft of whoever the face is for; the face says DROP TO ATTACH while
// the file hovers it.
func TestFilesDroppedOnTheFoldedFace(t *testing.T) {
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	if s.pr.open || s.pr.pinned {
		t.Fatal("the box was open before anything was dropped")
	}
	to, _ := s.promptTo()
	label := "New " + s.promptHarness() + " agent"
	if to != "" {
		label = "Reply to " + s.agentName(to, s.promptRows())
	}
	s.pr.dropHeld = true
	tt.Frame()
	if !tt.HasText("DROP TO ATTACH") {
		t.Errorf("no drop cue on the face: %q", tt.Texts())
	}
	s.pr.dropHeld = false
	tt.Frame()
	x, y := w.centre(t, label)
	if !tt.DropFiles(x, y, "/tmp/face shot.png") {
		t.Fatal("the folded face took no files")
	}
	tt.Frame()
	if !s.pr.open {
		t.Fatal("a file dropped on the face did not open the box")
	}
	draft := s.promptDraft(to)
	w.pump("the picture in the draft", func() bool { tt.Frame(); return strings.Contains(*draft, `/tmp/face\ shot.png`) })
}

// THE WAIT BOX COMES AND GOES (wait-choices.css · wc-in, wc-out): it rises 6 into place from
// nothing over 160 ms as the agent starts waiting, and once the agent goes on it sinks 4 and fades
// over 160 ms rather than vanishing in one frame; the box's words stay where they were throughout.
func TestWaitBoxComesAndGoes(t *testing.T) {
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	if err := tt.Click("Open Reviewer in full"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	tt.Advance(time.Second)
	at := func(raw string) {
		var a Activity
		if err := json.Unmarshal([]byte(raw), &a); err != nil {
			t.Fatal(err)
		}
		s.putActivity(a)
	}
	boxAt := func() image.Rectangle {
		t.Helper()
		r, ok := tt.Find("Prompt Reviewer")
		if !ok {
			t.Fatalf("no box: %q", tt.Texts())
		}
		return image.Rect(int(r.X), int(r.Y), int(r.X+r.W), int(r.Y+r.H))
	}
	// The ink of the band over the box where the wait box stands: how much differs from the paper.
	waitInk := func(over image.Rectangle) int {
		img := tt.Image()
		sc := float32(img.Bounds().Dx()) / 1180
		ink := 0
		base := img.RGBAAt(int(float32(over.Min.X)*sc)+2, int(float32(over.Min.Y)*sc)+2)
		for y := over.Min.Y; y < over.Max.Y; y += 2 {
			for x := over.Min.X; x < over.Max.X; x += 2 {
				c := img.RGBAAt(int(float32(x)*sc), int(float32(y)*sc))
				d := int(c.R) - int(base.R) + int(c.G) - int(base.G) + int(c.B) - int(base.B)
				if d < -60 || d > 60 {
					ink++
				}
			}
		}
		return ink
	}
	before := boxAt()
	band := image.Rect(before.Min.X-20, before.Min.Y-140, before.Min.X+360, before.Min.Y-12)
	quiet := waitInk(band)

	at(`{"terminalId":"rr-reviewer","phase":"waiting","waitChoice":{"kind":"menu","question":"Run the migration?","sub":null,"options":[{"key":"1","label":"Yes","detail":null},{"key":"2","label":"No","detail":null}],"cursor":0,"escIndex":1}}`)
	tt.Frame()
	if !tt.HasText("Run the migration?") {
		t.Fatalf("no wait box: %q", tt.Texts())
	}
	first := waitInk(band)
	tt.Advance(400 * time.Millisecond)
	tt.Frame()
	settled := waitInk(band)
	if settled-quiet < 200 {
		t.Fatalf("the settled wait box draws nothing over the box (%d against %d)", settled, quiet)
	}
	if first-quiet > (settled-quiet)/2 {
		t.Errorf("the wait box popped in whole (%d of %d at its first frame): it should rise from nothing", first-quiet, settled-quiet)
	}
	if boxAt() != before {
		t.Errorf("the box moved as the wait box came: %v → %v", before, boxAt())
	}

	// The agent goes on: the box sinks and fades rather than vanishing in the frame.
	at(`{"terminalId":"rr-reviewer","phase":"thinking"}`)
	tt.Frame()
	leaving := waitInk(band)
	if leaving-quiet < (settled-quiet)/2 {
		t.Errorf("the wait box vanished in one frame (%d of %d left): it should fade out", leaving-quiet, settled-quiet)
	}
	tt.Advance(400 * time.Millisecond)
	tt.Frame()
	if gone := waitInk(band); gone-quiet > 40 {
		t.Errorf("the wait box is still there after its exit (%d over %d)", gone, quiet)
	}
	if tt.HasText("Run the migration?") {
		t.Error("the gone menu still reads")
	}
	if boxAt() != before {
		t.Errorf("the box moved as the wait box went: %v → %v", before, boxAt())
	}
}
