package app

import (
	"context"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// looseSource is the fixture's machine with a pile of loose words: what waits, and what was taken.
type looseSource struct {
	*deepSource
	mu    sync.Mutex
	pile  source.LoosePile
	next  int64
	takes [][2]string
}

func (l *looseSource) LooseList(context.Context, string) (source.LoosePile, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return source.LoosePile{Loose: append([]source.LooseWord(nil), l.pile.Loose...), Taken: append([]source.LooseTake(nil), l.pile.Taken...)}, nil
}

func (l *looseSource) LooseAdd(_ context.Context, _ string, text string) (source.LooseWord, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.next++
	w := source.LooseWord{ID: l.next, At: float64(time.Now().UnixMilli()), Text: text}
	l.pile.Loose = append(l.pile.Loose, w)
	return w, nil
}

func (l *looseSource) LooseDrop(_ context.Context, _ string, id int64) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	for i, w := range l.pile.Loose {
		if w.ID == id {
			l.pile.Loose = append(l.pile.Loose[:i:i], l.pile.Loose[i+1:]...)
		}
	}
	return nil
}

func (l *looseSource) LooseTake(_ context.Context, id, words string) (source.LooseTake, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.takes = append(l.takes, [2]string{id, words})
	texts := []string{}
	for _, w := range l.pile.Loose {
		texts = append(texts, w.Text)
	}
	take := source.LooseTake{TerminalID: id, At: float64(time.Now().UnixMilli()), Texts: append(texts, words)}
	l.pile.Loose, l.pile.Taken = nil, append(l.pile.Taken, take)
	return take, nil
}

func (l *looseSource) taken() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.takes)
}

func looseStore(t *testing.T) (*Store, *looseSource, *ui.Tester, func(string, func() bool), context.CancelFunc) {
	t.Helper()
	dockMergedOn = true // the shipped dock
	t.Cleanup(func() { dockMergedOn = false })
	s, deep, pump, cancel := deepStore(t)
	src := &looseSource{deepSource: deep}
	s.src = src
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	tt.Frame()
	tt.Frame()
	return s, src, tt, pump, cancel
}

func shot(t *testing.T, tt *ui.Tester, name string) {
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		if f, err := os.Create(filepath.Join(dir, name)); err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
}

// ONE BAR (owner 12-17: 把待办胶囊和输入框合并): on the chat page the capsule's icons stand in the box,
// which is always there; no capsule of its own.
func TestLooseOneBarOnTheChatPage(t *testing.T) {
	s, _, tt, _, cancel := looseStore(t)
	defer cancel()
	if !hasLabel(tt, "Message the agents") {
		t.Fatalf("no box on the chat page: %q", tt.Texts())
	}
	box, _ := tt.Find("Message the agents")
	d := s.dockPending()
	arts, ok := tt.Find(dockCountLabel("Artifacts", len(d.items)+len(d.ritems), "new"))
	if !ok || arts.Y < box.Y-10 || arts.Y > box.Y+box.H || arts.X > box.X {
		t.Fatalf("the artifacts icon is not at the head of the box: icon %+v (%v) box %+v", arts, ok, box)
	}
	s.foldPrompt()
	tt.Frame()
	tt.Frame()
	if !hasLabel(tt, "Message the agents") {
		t.Fatal("Esc took the box away")
	}
	shot(t, tt, "loose-bar.png")
}

// LOOSE WORDS (owner 12-17): words with no @ wait at the feed's foot, no agent made of them; the
// next @ takes them all with its own, and they leave the foot.
func TestLooseWordsAreTakenByTheNextAt(t *testing.T) {
	s, src, tt, pump, cancel := looseStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	before := len(s.openWorkspace().Agents)
	for _, w := range []string{"登录先只做 Mac", "手机下周再说"} {
		*s.promptDraft("") = w
		s.promptSubmit("", s.promptRows())
	}
	pump("the two waiting", func() bool { return len(s.loose.words) == 2 })
	if len(s.openWorkspace().Agents) != before || *s.promptDraft("") != "" {
		t.Fatal("words with no @ made an agent, or stayed in the box")
	}
	tt.Frame()
	tt.Frame()
	texts := strings.Join(tt.Texts(), "\n")
	if !strings.Contains(texts, "手机下周再说") || !strings.Contains(texts, "Waiting for an @") {
		t.Fatalf("the waiting words are not at the foot: %q", tt.Texts())
	}
	*s.promptDraft("") = "@Reviewer 看一下"
	if got := s.loosePreview(*s.promptDraft(""), s.promptRows()); got != "→ Reviewer takes the 2 waiting messages with this" {
		t.Fatalf("preview %q", got)
	}
	shot(t, tt, "loose-waiting.png")
	s.promptSubmit("", s.promptRows())
	pump("the take", func() bool { return src.taken() == 1 && len(s.loose.taken) == 1 })
	src.mu.Lock()
	got := src.takes[0]
	src.mu.Unlock()
	if got[0] != reviewer.ID || got[1] != "看一下" {
		t.Fatalf("taken as %q", got)
	}
	if len(s.loose.words) != 0 || len(s.loose.swallow) != 2 {
		t.Fatalf("the words did not leave the foot: %d waiting, %d going", len(s.loose.words), len(s.loose.swallow))
	}
	// Its round shows the three as the bubbles they were.
	ps := s.loosePrompts(reviewer, roundPrompt{text: "登录先只做 Mac\n手机下周再说\n看一下", at: 3})
	if len(ps) != 3 || ps[1].text != "手机下周再说" || ps[2].text != "看一下" {
		t.Fatalf("bubbles %+v", ps)
	}
	// Another agent's prompt of the same lines is not taken for one.
	if ps := s.loosePrompts(chatAgentNamed(t, s, "Planner"), roundPrompt{text: "登录先只做 Mac\n手机下周再说\n看一下"}); len(ps) != 1 {
		t.Fatalf("another agent's prompt split: %+v", ps)
	}
	// With nothing waiting, an @ goes as it always did.
	*s.promptDraft("") = "@Reviewer 再看一下"
	s.promptSubmit("", s.promptRows())
	if src.taken() != 1 {
		t.Fatal("an @ with nothing waiting went through the pile")
	}
}

// A waiting message can be taken back with its ×.
func TestLooseWordTakenBack(t *testing.T) {
	s, src, tt, pump, cancel := looseStore(t)
	defer cancel()
	*s.promptDraft("") = "说错了"
	s.promptSubmit("", s.promptRows())
	pump("waiting", func() bool { return len(s.loose.words) == 1 })
	tt.Frame()
	tt.Frame()
	must(t, tt.Click("Take back: 说错了"))
	tt.Frame()
	if len(s.loose.words) != 0 {
		t.Fatal("× left it waiting")
	}
	pump("dropped at the machine", func() bool { l, _ := src.LooseList(context.Background(), ""); return len(l.Loose) == 0 })
}

// On a phone the one bar keeps its words' room: icons, the words and Send in one row.
func TestLooseOneBarOnAPhone(t *testing.T) {
	s, _, tt, _, cancel := looseStore(t)
	defer cancel()
	tt.SetSize(390, 844)
	for i := 0; i < 4; i++ {
		tt.Frame()
	}
	in, ok := tt.Find("Message the agents")
	if !ok || in.W < 60 {
		t.Fatalf("the phone's words field is %+v (%v)", in, ok)
	}
	_ = s
	shot(t, tt, "loose-phone.png")
}

// Two quick words and an @ at once: the @ takes both, in the order said.
func TestLooseQuickSendsKeepTheirOrder(t *testing.T) {
	s, src, _, pump, cancel := looseStore(t)
	defer cancel()
	for _, w := range []string{"一", "二", "三"} {
		*s.promptDraft("") = w
		s.promptSubmit("", s.promptRows())
	}
	*s.promptDraft("") = "@Reviewer 四"
	s.promptSubmit("", s.promptRows())
	pump("the take", func() bool { return src.taken() == 1 && len(s.loose.taken) == 1 })
	if got := strings.Join(s.loose.taken[0].Texts, ","); got != "一,二,三,四" {
		t.Fatalf("taken in the order %q", got)
	}
	if l, _ := src.LooseList(context.Background(), ""); len(l.Loose) != 0 {
		t.Fatalf("left behind: %+v", l.Loose)
	}
}
