package app

import (
	"context"
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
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
	added [][2]string // workspace, words: every add
}

func (l *looseSource) LooseList(context.Context, string) (source.LoosePile, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return source.LoosePile{Loose: append([]source.LooseWord(nil), l.pile.Loose...), Taken: append([]source.LooseTake(nil), l.pile.Taken...)}, nil
}

func (l *looseSource) LooseAdd(_ context.Context, ws string, text, who string) (source.LooseWord, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.next++
	l.added = append(l.added, [2]string{ws, text})
	w := source.LooseWord{ID: l.next, At: float64(time.Now().UnixMilli()), Text: text, Who: who}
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

func (l *looseSource) LooseTake(_ context.Context, id, words, who string) (source.LooseTake, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.takes = append(l.takes, [2]string{id, words})
	texts, whos := []string{}, []string{}
	for _, w := range l.pile.Loose {
		texts, whos = append(texts, w.Text), append(whos, w.Who)
	}
	take := source.LooseTake{TerminalID: id, At: float64(time.Now().UnixMilli()), Texts: append(texts, words), Who: append(whos, who)}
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
	var src *looseSource
	s, _, pump, cancel := deepStoreAs(t, func(deep *deepSource) source.Source {
		src = &looseSource{deepSource: deep}
		return src
	})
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
	arts, ok := tt.Find(dockArtifactsLabel(d))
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
	sorbetOn(t)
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
	if !strings.Contains(texts, "手机下周再说") || !strings.Contains(texts, "@ an agent to send 2 ideas together") {
		t.Fatalf("the waiting words are not at the foot: %q", tt.Texts())
	}
	*s.promptDraft("") = "@Reviewer 看一下"
	if got := s.loosePreview(*s.promptDraft(""), s.promptRows()); got != "Reviewer will receive 2 ideas with this prompt" {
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

// EACH LINE ITS SPEAKER'S (owner 12-18: 「anvztor: 帮我处理一下这个issue drej: 最后导出报告…一句一发送一
// 气泡框」): a waiting word stands under who said it, one bubble a message; the @ hands them over
// with its own, each a "who: words" line, and the agent's round keeps them as those bubbles.
func TestLooseWordsCarryTheirSpeaker(t *testing.T) {
	s, src, tt, pump, cancel := looseStore(t)
	defer cancel()
	s.account.status.Username = "drej"
	reviewer := chatAgentNamed(t, s, "Reviewer")
	// A word the phone said, as a read of the pile brought it (after any read already on its way).
	pump("no read on its way", func() bool { return !s.loose.busy })
	phone := source.LooseWord{ID: 1, At: float64(time.Now().UnixMilli()), Text: "帮我处理一下这个issue", Who: "anvztor"}
	src.mu.Lock()
	src.next = 1
	src.pile.Loose = []source.LooseWord{phone}
	src.mu.Unlock()
	s.loose.words, s.loose.at = []source.LooseWord{phone}, time.Now()
	*s.promptDraft("") = "最后导出报告"
	s.promptSubmit("", s.promptRows())
	pump("both waiting", func() bool { return len(s.loose.words) == 2 })
	tt.Frame()
	tt.Frame()
	texts := strings.Join(tt.Texts(), "\n")
	for _, want := range []string{"anvztor · ", "drej · ", "帮我处理一下这个issue", "最后导出报告"} {
		if !strings.Contains(texts, want) {
			t.Fatalf("the foot has no %q: %q", want, tt.Texts())
		}
	}
	shot(t, tt, "loose-speakers.png")
	*s.promptDraft("") = "@Reviewer 看一下"
	s.promptSubmit("", s.promptRows())
	pump("the take", func() bool { return src.taken() == 1 && len(s.loose.taken) == 1 })
	take := s.loose.taken[0]
	if len(take.Who) != 3 || take.Line(0) != "anvztor: 帮我处理一下这个issue" || take.Line(1) != "drej: 最后导出报告" || take.Line(2) != "drej: 看一下" {
		t.Fatalf("taken as %+v", take)
	}
	// The prompt the Mac sends (main/loose-words.ts · takenPrompt) splits back into the three bubbles.
	ps := s.loosePrompts(reviewer, roundPrompt{text: "anvztor: 帮我处理一下这个issue\ndrej: 最后导出报告\ndrej: 看一下", at: 3})
	if len(ps) != 3 || ps[0].text != "帮我处理一下这个issue" || ps[0].who != "anvztor" || ps[2].text != "看一下" || ps[2].who != "drej" {
		t.Fatalf("bubbles %+v", ps)
	}
}

// A PHONE DOES AS THE DESK DOES (owner 12-18): with no @ its words wait on the Active board, no new agent.
func TestLooseWordsOnAPhone(t *testing.T) {
	s, _, _, pump, cancel := looseStore(t)
	defer cancel()
	s.account.status.Username = "anvztor"
	tt := ui.NewTester(s.View, 390, 844)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	tt.Frame()
	tt.Frame()
	before := len(s.openWorkspace().Agents)
	*s.promptDraft("") = "帮我处理一下这个issue"
	s.promptSubmit("", s.promptRows())
	pump("the word waiting", func() bool { return len(s.loose.words) == 1 })
	if len(s.openWorkspace().Agents) != before || s.loose.words[0].Who != "anvztor" {
		t.Fatalf("a phone's word made an agent, or lost its speaker: %+v", s.loose.words)
	}
	tt.Frame()
	tt.Frame()
	if !strings.Contains(strings.Join(tt.Texts(), "\n"), "anvztor · ") {
		t.Fatalf("no speaker on the phone's bubble: %q", tt.Texts())
	}
	shot(t, tt, "loose-phone.png")
}

// A ROOM MEMBER SHARES THE ACTIVE BOARD (owner 12-20: 「我在active视图发的消息，其他被邀请用户收不到」):
// the owner's waiting words stand in the member's feed, the member's own no-@ words join them, and
// only the member's own carry the × to take back.
func TestRoomMemberSharesTheActiveBoard(t *testing.T) {
	s, src, tt, pump, cancel := looseStore(t)
	defer cancel()
	s.account.status.Username = "tutu365"
	asked := 0
	s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) { asked++ }}
	src.LooseAdd(context.Background(), "", "你们在干嘛", "anvztor")
	pump("the owner's word", func() bool {
		s.looseRefresh(s.openWorkspace().ID, true) // a read already on its way would have missed it
		return len(s.loose.words) == 1
	})

	*s.promptDraft("") = "我也看看"
	s.promptSubmit("", s.promptRows())
	pump("the member's word waiting", func() bool { return len(s.loose.words) == 2 })
	if asked != 0 || s.loose.words[1].Who != "tutu365" {
		t.Fatalf("a member's no-@ words went to the room's chat (%d) or lost their speaker: %+v", asked, s.loose.words)
	}
	if s.looseMayDrop(s.loose.words[0]) || !s.looseMayDrop(s.loose.words[1]) {
		t.Fatal("a member may take back the owner's word, or not their own")
	}
	tt.Frame()
	tt.Frame()
	if texts := strings.Join(tt.Texts(), "\n"); !strings.Contains(texts, "anvztor · ") || !strings.Contains(texts, "tutu365 · ") {
		t.Fatalf("the board does not show both speakers: %q", tt.Texts())
	}
	shot(t, tt, "loose-member.png")
}

// A MEMBER'S @NAME PROMPTS THAT AGENT (L444), waiting words or none: it goes through the room's
// door (the take), never the room's one agent, and the room's refusal comes back as its sentence.
func TestRoomMemberAtNamePromptsThatAgent(t *testing.T) {
	s, src, _, pump, cancel := looseStore(t)
	defer cancel()
	s.account.status.Username = "tutu365"
	asked := 0
	s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) { asked++ }}
	*s.promptDraft("") = "@Reviewer 帮我跑一下测试"
	s.promptSubmit("", s.promptRows())
	pump("the take", func() bool { return src.taken() == 1 })
	if asked != 0 || src.takes[0][1] != "帮我跑一下测试" || src.takes[0][0] == "" {
		t.Fatalf("a member's @Name went to the room's agent (%d) or not as said: %v", asked, src.takes)
	}
	if got := s.looseRefusal("Not sent: ", &api.HTTPError{Status: 403, Body: `{"error":"agent_owner_only"}`}); got != "Only @anvztor can ask the agent in this room." {
		t.Fatalf("collaboration off says %q", got)
	}
}

// A MEMBER STOPS A RUNNING AGENT FROM THE FEED, AND THE FEED SAYS WHO ANSWERED (L446).
func TestRoomMemberStopAndWhoAnswered(t *testing.T) {
	s, _, tt, _, cancel := looseStore(t)
	defer cancel()
	s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
	var reviewer FleetAgent
	for _, a := range s.openWorkspace().Agents {
		if a.Name == "Reviewer" {
			reviewer = a
		}
	}
	s.loose.acts = []source.LooseAct{{TerminalID: reviewer.ID, At: float64(time.Now().UnixMilli()), Who: "tutu365", Act: "answered", Words: "Yes"}}
	tt.Frame()
	tt.Frame()
	if _, ok := tt.Access("Stop Reviewer"); !ok {
		t.Fatalf("no Stop on the member's running agent: %q", tt.Texts())
	}
	if !tt.HasText("tutu365 answered “Yes”") {
		t.Fatalf("the feed does not say who answered: %q", tt.Texts())
	}
	// A Stop on its way says so, and its button takes no second press.
	s.loose.stopping = map[string]bool{reviewer.ID: true}
	tt.Frame()
	tt.Frame()
	if _, ok := tt.Access("Stopping Reviewer"); !ok {
		t.Fatalf("no Stopping… while the Stop is on its way: %q", tt.Texts())
	}
	s.loose.stopping = nil
	if got := menuActLabel(&WaitChoice{Options: []WaitOption{{Label: "Yes"}, {Label: "No"}}}, map[string]any{"kind": "row", "index": 1}); got != "No" {
		t.Fatalf("label %q", got)
	}
	shot(t, tt, "member-stop-acts.png")
}

// failingPresets is a machine whose preset list is refused (a room member's relay answers 404).
type failingPresets struct {
	*looseSource
	asks *presetAsks
}

// presetAsks is when the preset list was asked for, each time.
type presetAsks struct {
	mu sync.Mutex
	at []time.Time
}

func (a *presetAsks) times() []time.Time {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]time.Time(nil), a.at...)
}

func (f failingPresets) ListPresets(context.Context) ([]source.Preset, error) {
	f.asks.mu.Lock()
	f.asks.at = append(f.asks.at, time.Now())
	f.asks.mu.Unlock()
	return nil, errors.New("api: 404 not_found")
}

func (failingPresets) AnswerMenu(context.Context, string, source.MenuAnswer) (source.MenuResult, error) {
	return source.MenuResult{}, nil
}
func (failingPresets) SpeakAvailable(context.Context) (bool, error) { return false, nil }
func (failingPresets) SpeakAudio(context.Context, string, string, string) ([]byte, string, error) {
	return nil, "", nil
}
func (failingPresets) SpeakCancel(string)                                             {}
func (failingPresets) SaveAttachment(context.Context, string, []byte) (string, error) { return "", nil }

// A REFUSED PRESET LIST IS NOT ASKED EVERY FRAME (QA 0.8.212: ~3.5 refused reads a second from a member).
func TestPresetsRefusedAreNotAskedEveryFrame(t *testing.T) {
	s, src, tt, pump, cancel := looseStore(t)
	defer cancel()
	asks := &presetAsks{}
	s.src = failingPresets{looseSource: src, asks: asks}
	s.pr.presetsAsked, s.pr.presetsAgain = false, time.Time{}
	s.askPresets()
	pump("the refusal", func() bool { return len(asks.times()) == 1 && !s.pr.presetsAsked })
	for i := 0; i < 20; i++ {
		s.askPresets()
		tt.Frame()
	}
	// Asked again no sooner than a presetsRetry after the ask before. Twenty frames last longer
	// than that under the race detector, where it is asked a second time, and rightly.
	at := asks.times()
	for i := 1; i < len(at); i++ {
		if gap := at[i].Sub(at[i-1]); gap < presetsRetry {
			t.Fatalf("a refused preset list was asked again after %v: %d times in 20 frames", gap, len(at))
		}
	}
	// A room member never asks: presets are no guest route.
	pump("no ask on its way", func() bool { return !s.pr.presetsAsked })
	asked := len(asks.times())
	s.pr.presetsAgain = time.Time{}
	s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
	s.askPresets()
	if s.pr.presetsAsked || len(asks.times()) != asked {
		t.Fatal("a room member asked for the preset list")
	}
}

// stoppingSource answers a room's Stop and counts it.
type stoppingSource struct {
	*looseSource
	stops *int32
}

func (s stoppingSource) StopTurn(context.Context, string) (source.StopAnswer, error) {
	atomic.AddInt32(s.stops, 1)
	return source.Stopped, nil
}

// A MEMBER'S STOP PRESS SENDS THE STOP (QA 0.8.218: three presses, no request), with the box focused
// and words just sent, as QA had it.
func TestRoomMemberStopPressSendsTheStop(t *testing.T) {
	s, src, tt, pump, cancel := looseStore(t)
	defer cancel()
	var stops int32
	s.src = stoppingSource{looseSource: src, stops: &stops}
	s.member = &roomMember{owner: "anvztor", say: func(string, func(string)) {}}
	s.openPrompt()
	tt.Frame()
	tt.Frame()
	if err := tt.Click("Stop Reviewer"); err != nil {
		t.Fatalf("no Stop to press: %v\n%q", err, tt.Texts())
	}
	pump("the Stop sent", func() bool { return atomic.LoadInt32(&stops) == 1 })
}

// A Stop the agent did not take says so, and never that it stopped.
func TestRoomStopStillRunningIsSaid(t *testing.T) {
	if got := p7ChatErrorSentence("still_running", "anvztor"); got != roomStillRunning {
		t.Fatalf("said %q", got)
	}
}
