package app

import (
	"context"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/cookrew/cookrew-app/native/core/seal2"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// slowSaver is a prompt source whose machine takes took to save each attachment, or never answers.
type slowSaver struct {
	*promptSource
	took  time.Duration
	never bool
}

func newSlowSaver(took time.Duration, never bool) *slowSaver {
	return &slowSaver{promptSource: &promptSource{accountSource: &accountSource{}}, took: took, never: never}
}

func (p *slowSaver) SaveAttachment(ctx context.Context, name string, _ []byte) (string, error) {
	var saved <-chan time.Time
	if !p.never {
		saved = time.After(p.took)
	}
	select {
	case <-saved:
		return "/att/" + name, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

type givenFile struct {
	name string
	size int
}

// giveThrough puts files through the store's own attach, as the paperclip does, and answers the
// draft, what the box says and how long the give took, once it ended.
func giveThrough(t *testing.T, src *slowSaver, files ...givenFile) (draft, said string, took time.Duration) {
	t.Helper()
	updates := make(chan func(), 1)
	s := &Store{}
	s.ctx, s.src, s.update = t.Context(), src, func(fn func()) { updates <- fn }
	start := time.Now()
	s.attachInto("agent", func(ctx context.Context, pr source.Prompting) ([]string, error) {
		var paths []string
		for _, f := range files {
			p, err := saveAttachment(ctx, pr, f.name, make([]byte, f.size))
			if err != nil {
				return paths, err
			}
			paths = append(paths, p)
		}
		return paths, nil
	})
	(<-updates)()
	if s.pr.attaching != 0 {
		t.Fatalf("the box still says attaching: %d", s.pr.attaching)
	}
	return *s.promptDraft("agent"), s.pr.err, time.Since(start)
}

// A phone on a weak line: the sealed link carries 1.5 MB at 22 KB/s in about a minute and a
// half. A give had one minute as a whole, so on such a line the file never got there.
func TestAnAttachmentHasTheTimeASlowLineNeeds(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		draft, said, took := giveThrough(t, newSlowSaver(93*time.Second, false), givenFile{"clip.mov", 3 << 19})
		if said != "" || !strings.Contains(draft, "/att/clip.mov") {
			t.Fatalf("after %s the draft is %q and the box says %q", took, draft, said)
		}
	})
}

// Files given together each have their own time, not one minute between them.
func TestEachFileOfAGiveHasItsOwnTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		draft, said, took := giveThrough(t, newSlowSaver(45*time.Second, false), givenFile{"one.txt", 16}, givenFile{"two.txt", 16})
		if said != "" || !strings.Contains(draft, "/att/one.txt") || !strings.Contains(draft, "/att/two.txt") {
			t.Fatalf("after %s the draft is %q and the box says %q", took, draft, said)
		}
	})
}

// A machine that never answers: the attach ends when the file's time is over, and says so in the
// file's words; the box is free again.
func TestAnAttachmentThatNeverArrivesIsGivenUp(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		draft, said, took := giveThrough(t, newSlowSaver(0, true), givenFile{"notes.txt", 16})
		if want := "Could not attach: notes.txt did not arrive in 60 s"; said != want || draft != "" {
			t.Fatalf("the box says %q, want %q; the draft is %q", said, want, draft)
		}
		if took != attachWithin(16) {
			t.Fatalf("given up after %s, want %s", took, attachWithin(16))
		}
	})
}

// The time follows the bytes: a minute, and what they need on the slowest line the sealed link
// carries, one record in a POST's time.
func TestAttachWithinFollowsTheSlowestLine(t *testing.T) {
	if seal2.SlowestLine != 13107 {
		t.Fatalf("the slowest line is %d bytes a second, want 13107: a record of %d in 20 s", seal2.SlowestLine, seal2.RecordMax)
	}
	for n, want := range map[int]time.Duration{0: time.Minute, 3 << 19: 3 * time.Minute, 4 << 20: 380 * time.Second} {
		if got := attachWithin(n).Truncate(time.Second); got != want {
			t.Fatalf("%d bytes have %s, want %s", n, got, want)
		}
	}
}
