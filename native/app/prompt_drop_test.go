package app

import (
	"context"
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
