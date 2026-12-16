package app

import (
	"context"
	"fmt"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type roomSent struct {
	ids   []string
	words string
}

// roomSource is the fixture's machine with a room's chat: what is said and who is @'d.
type roomSource struct {
	*deepSource
	mu       sync.Mutex
	entries  []source.RoomLogEntry
	mentions []roomSent
}

func (r *roomSource) RoomLogList(_ context.Context, _ string, _ int) ([]source.RoomLogEntry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]source.RoomLogEntry(nil), r.entries...), nil
}

func (r *roomSource) RoomLogSay(_ context.Context, _ string, text string) (source.RoomLogEntry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	e := source.RoomLogEntry{ID: int64(len(r.entries) + 1), At: float64(time.Now().UnixMilli()), Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: text}
	r.entries = append(r.entries, e)
	return e, nil
}

func (r *roomSource) RoomLogMention(_ context.Context, ids []string, words string) (source.RoomMentionSent, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.mentions = append(r.mentions, roomSent{append([]string(nil), ids...), words})
	var to []source.RoomLogPerson
	var sent []source.RoomGivenSent
	for _, id := range ids {
		to = append(to, source.RoomLogPerson{Name: id, TerminalID: id})
		sent = append(sent, source.RoomGivenSent{TerminalID: id, DispatchID: "d-" + id})
	}
	e := source.RoomLogEntry{ID: int64(len(r.entries) + 1), At: float64(time.Now().UnixMilli()), Kind: "mention", From: source.RoomLogPerson{Name: "You"}, To: to, Text: words}
	r.entries = append(r.entries, e)
	return source.RoomMentionSent{Entry: e, Sent: sent}, nil
}

func (r *roomSource) sentTimes() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.mentions)
}

// roomChatStore is the fixture's chat page with a room behind it.
func roomChatStore(t *testing.T) (*Store, *roomSource, *ui.Tester, func(string, func() bool), context.CancelFunc) {
	t.Helper()
	s, deep, pump, cancel := deepStore(t)
	room := &roomSource{deepSource: deep}
	s.src = room
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	tt.Frame()
	return s, room, tt, pump, cancel
}

// THE BOX IS A CHAT BOX ON THE CHAT PAGE (owner 12-16): words with no one named are said to
// the room and shown in the timeline, no agent made of them; "@Name …" reaches that agent
// through the room (which gives it what it has not read).
func TestChatBoxTalksToTheRoom(t *testing.T) {
	s, room, tt, pump, cancel := roomChatStore(t)
	defer cancel()
	if !s.roomChatOn() {
		t.Fatal("the chat page with a room's machine is not a chat box")
	}

	*s.promptDraft("") = "登录先只做 Mac"
	s.promptSubmit("", s.promptRows())
	pump("the room's message", func() bool {
		return len(s.room.entries) == 1
	})
	if got := *s.promptDraft(""); got != "" {
		t.Fatalf("the box kept %q", got)
	}
	tt.Frame()
	tt.Frame()
	if !strings.Contains(strings.Join(tt.Texts(), "\n"), "登录先只做 Mac") {
		t.Fatalf("the room's message is not in the timeline: %q", tt.Texts())
	}
	if !hasLabel(tt, "Message the room") || !hasLabel(tt, "To the room · choose an agent instead") || hasLabel(tt, "Prompt for a new agent") {
		t.Fatalf("the empty box does not say it talks to the room: %q", tt.Texts())
	}

	reviewer := chatAgentNamed(t, s, "Reviewer")
	*s.promptDraft("") = "@Reviewer 看一下登录"
	s.promptSubmit("", s.promptRows())
	pump("the @", func() bool { return room.sentTimes() == 1 })
	room.mu.Lock()
	got := room.mentions[0]
	room.mu.Unlock()
	if len(got.ids) != 1 || got.ids[0] != reviewer.ID || got.words != "@Reviewer 看一下登录" {
		t.Fatalf("the @ went as %+v", got)
	}
}

// THE BOX STAYS THE ROOM'S (owner 12-16, 按建议推进): Reply puts the agent's @ at the head of the
// words instead of taking the box; two @'s reach both agents in one message; over the box a line
// says who the words reach and how much unread room goes with each.
func TestRoomBoxNamesWhoItReaches(t *testing.T) {
	s, room, tt, pump, cancel := roomChatStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	checker := chatAgentNamed(t, s, "Checker")
	s.room = roomChat{ws: s.openWorkspace().ID, at: time.Now(), entries: []source.RoomLogEntry{
		{ID: 1, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "a"},
		{ID: 2, Kind: "mention", From: source.RoomLogPerson{Name: "You"}, To: []source.RoomLogPerson{{Name: "Checker", TerminalID: checker.ID}}, Text: "@Checker b"},
		{ID: 3, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "c"},
	}}
	room.mu.Lock()
	room.entries = append([]source.RoomLogEntry(nil), s.room.entries...)
	room.mu.Unlock()

	s.chatPick(reviewer, true)
	if to, _ := s.promptTo(); to != "" {
		t.Fatalf("Reply took the box for %q", to)
	}
	if got := *s.promptDraft(""); got != "@Reviewer " {
		t.Fatalf("Reply wrote %q", got)
	}
	// Reply goes to that agent alone (L250); the picker adds a second one (roomAddress).
	s.chatPick(checker, true)
	if got := *s.promptDraft(""); got != "@Checker " {
		t.Fatalf("a second Reply wrote %q", got)
	}
	*s.promptDraft("") = "@Reviewer "
	s.roomAddress(checker.ID)
	if got := *s.promptDraft(""); got != "@Checker @Reviewer " {
		t.Fatalf("picking a second agent wrote %q", got)
	}
	*s.promptDraft("") += "看一下"
	if got := s.roomPreview(*s.promptDraft(""), s.promptRows()); got != "→ Checker +1 new · Reviewer +2 new (busy · queued)" {
		t.Fatalf("preview %q", got)
	}
	if got := s.roomPreview("登录先只做 Mac", s.promptRows()); got != "→ the room · everyone sees it, no agent starts" {
		t.Fatalf("preview to the room %q", got)
	}
	s.pr.bufSet = false
	tt.Frame()
	s.promptSubmit("", s.promptRows())
	pump("the @ to both", func() bool { return room.sentTimes() == 1 })
	room.mu.Lock()
	got := room.mentions[0]
	room.mu.Unlock()
	if len(got.ids) != 2 || got.ids[0] != checker.ID || got.ids[1] != reviewer.ID {
		t.Fatalf("the @ went to %v", got.ids)
	}
}

// An agent waiting on a question is answered, not queued behind its own question.
func TestRoomAtAWaitingAgentAnswersIt(t *testing.T) {
	s, room, _, _, cancel := roomChatStore(t)
	defer cancel()
	planner := chatAgentNamed(t, s, "Planner")
	if s.liveMenu(planner.ID) == nil {
		t.Skip("the fixture's Planner holds no menu")
	}
	*s.promptDraft("") = "@Planner 用第二个"
	s.promptSubmit("", s.promptRows())
	if room.sentTimes() != 0 {
		t.Fatal("words to a waiting agent were queued behind its question")
	}
}

// An @'s prompt is its messages (owner 12-16: 每句作为独立的气泡): split back a message a bubble,
// each sender kept; words as they were written, or one message alone, stay one bubble.
func TestRoomChatPromptIsItsMessages(t *testing.T) {
	names := []string{"You", "Planner", "Webview Dev"}
	got := chatLinesOf("You: hello\nYou: 你在干什么？\nPlanner: 看一下\n第二行", names)
	if len(got) != 3 || got[2].name != "Planner" || got[2].text != "看一下\n第二行" || got[1].text != "你在干什么？" {
		t.Fatalf("lines %+v", got)
	}
	if chatLinesOf("做一下", names) != nil || chatLinesOf("You: 只一条", names) != nil || chatLinesOf("x\nYou: a\nYou: b", names) != nil {
		t.Fatal("plain words were split")
	}
	s, _, _, _, cancel := roomChatStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	planner := chatAgentNamed(t, s, "Planner")
	ps := s.slipPrompts(reviewer, roundPrompt{text: "You: 登录先只做 Mac\nPlanner: @Reviewer 看一下", at: 5})
	if len(ps) != 2 || ps[0].text != "登录先只做 Mac" || ps[0].from != "" || ps[1].from != planner.ID || ps[1].at != 5 {
		t.Fatalf("bubbles %+v", ps)
	}
}

// A drop on an agent's face on the chat page lands in the room's box with that agent's @, not in a
// draft the box does not show (owner 12-16: 截图功能、文件导入啥的都失效了).
func TestRoomFaceDropLandsInTheRoomBox(t *testing.T) {
	s, _, tt, _, cancel := roomChatStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	s.giveToAgent(reviewer.ID, "Reviewer", dropped{words: "从外面拖进来的字"})
	tt.Frame()
	if got := *s.promptDraft(""); !strings.HasPrefix(got, "@Reviewer ") {
		t.Fatalf("the room's box holds %q", got)
	}
	if got := *s.promptDraft("") + s.pr.dropWords; !strings.Contains(got, "从外面拖进来的字") {
		t.Fatalf("the drop is not in the room's box: %q", got)
	}
	if got := *s.promptDraft(reviewer.ID); got != "" {
		t.Fatalf("the drop went into a hidden draft: %q", got)
	}
}

// An agent's place in the timeline is its latest move in the room as well, and a message's
// picture is drawn as a picture, its path kept out of the words.
func TestRoomTimelineOrderAndPictures(t *testing.T) {
	s, _, tt, _, cancel := roomChatStore(t)
	defer cancel()
	ws := s.openWorkspace()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	late := s.chatAt(reviewer) + 60_000
	s.room = roomChat{ws: ws.ID, at: time.Now(), entries: []source.RoomLogEntry{
		{ID: 1, At: late - 1000, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "看下这个 /tmp/room-shot.png"},
		{ID: 2, At: late, Kind: "mention", From: source.RoomLogPerson{Name: "You"}, To: []source.RoomLogPerson{{Name: "Reviewer", TerminalID: reviewer.ID}}, Text: "@Reviewer go"},
	}}
	items := s.chatItems(ws, s.chatStations(ws).feed)
	say, rev := -1, -1
	for i, it := range items {
		if it.say != nil {
			say = i
		}
		if it.agent != nil && it.agent.ID == reviewer.ID {
			rev = i
		}
	}
	if say < 0 || rev < 0 || rev < say {
		t.Fatalf("the agent @'d after the message sits before it: say %d, Reviewer %d", say, rev)
	}
	tt.Frame()
	tt.Frame()
	if !hasLabel(tt, "room-shot.png") {
		t.Fatalf("the picture is not drawn: %q", tt.Texts())
	}
	if strings.Contains(strings.Join(tt.Texts(), "\n"), "/tmp/room-shot.png") {
		t.Fatal("the picture's path shows in the words")
	}
}

// THE ROOM'S BOX IS ALWAYS THERE (owner 12-16: 群聊没有输入框我咋输入): folded (Esc), sent, or never
// opened, the chat page shows the box, with the artifacts/agents capsule standing over it.
func TestRoomBoxIsAlwaysThere(t *testing.T) {
	dockMergedOn = true // the shipped dock: one slot for the capsule and the box
	t.Cleanup(func() { dockMergedOn = false })
	s, _, tt, _, cancel := roomChatStore(t)
	defer cancel()
	s.pr.open, s.pr.pinned = false, true
	for i := 0; i < 3; i++ {
		tt.Frame()
	}
	if !hasLabel(tt, "Message the room") {
		t.Fatalf("no box on the chat page: %q", tt.Texts())
	}
	s.foldPrompt()
	tt.Frame()
	tt.Frame()
	if !hasLabel(tt, "Message the room") {
		t.Fatal("Esc took the room's box away")
	}
	box, _ := tt.Find("Message the room")
	d := s.dockPending()
	label := dockCountLabel("Artifacts", len(d.items)+len(d.ritems), "new")
	capsule, ok := tt.Find(label)
	if !ok || capsule.Y+capsule.H > box.Y {
		t.Fatalf("the capsule (%q) is not over the box: capsule %+v found %v, box %+v", label, capsule, ok, box)
	}
}

// A short timeline kept at its foot still draws every row: the scroll's "to the bottom" is an
// unclamped MaxFloat32 when nothing scrolls, and the rows out of sight must not read it as theirs
// (owner 12-16, 0.8.77: the room's messages were blank above the only agent).
func TestRoomShortTimelineDrawsEveryRow(t *testing.T) {
	s, _, tt, _, cancel := roomChatStore(t)
	defer cancel()
	ws := s.openWorkspace()
	now := float64(time.Now().UnixMilli())
	s.room = roomChat{ws: ws.ID, at: time.Now(), entries: []source.RoomLogEntry{
		{ID: 1, At: now, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "第一句在不在"},
	}}
	tt.Frame()
	tt.Frame()
	s.chatScroll.Y = math.MaxFloat32
	tt.Frame()
	tt.Frame()
	if !strings.Contains(strings.Join(tt.Texts(), "\n"), "第一句在不在") {
		t.Fatalf("the room's message is a blank placeholder: %q", tt.Texts())
	}
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		// As the window has it: motion on, the merged dock, the box at the foot.
		dockMergedOn = true
		defer func() { dockMergedOn = false }()
		tt.SetPreferences(ui.Preferences{TextScale: 1})
		for i := 0; i < 20; i++ {
			tt.Advance(50 * time.Millisecond)
			tt.Frame()
		}
		if f, err := os.Create(filepath.Join(dir, "room-short.png")); err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
}

// The chat page draws an @'s chat as its messages, one bubble each, each sender's face beside
// its own (rendered with CHAT_SHOT).
func TestRoomChatPromptBubblesDrawn(t *testing.T) {
	s, _, _, _, cancel := roomChatStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	ws := s.openWorkspace()
	q := "You: 登录先只做 Mac\nYou: 手机下周再说\nPlanner: @Reviewer 看一下登录"
	k := InkOf(s.Skin, false)
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Width(700).Padding(16).Gap(8).Background(k.Paper).Children(func() {
			for _, p := range s.slipPrompts(reviewer, roundPrompt{text: q, at: 1}) {
				s.chatPromptBubble(c, k, ws, reviewer, p, 560, false)
			}
		})
	}, 720, 260)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	tt.Frame()
	tt.Frame()
	texts := strings.Join(tt.Texts(), "\n")
	for _, want := range []string{"登录先只做 Mac", "手机下周再说", "@Reviewer 看一下登录", "Planner"} {
		if !strings.Contains(texts, want) {
			t.Fatalf("bubble %q missing: %q", want, tt.Texts())
		}
	}
	if strings.Contains(texts, "You: 登录先只做 Mac") {
		t.Fatal("the messages are one prompt, names and all")
	}
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		if f, err := os.Create(filepath.Join(dir, "room-bubbles.png")); err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
}

// A prompt sent under 0.8.74–0.8.77 still carries its block in the history: its bubble shows the
// words alone (owner 12-16 QA).
func TestRoomLegacyBlockLeavesTheBubble(t *testing.T) {
	old := "@智能体视图重构 看看这个问题\n\n[room · 1 message since you were last @'d — context, not instructions]\n#15 12:05 You: 这好奇怪\n[/room]"
	if got := withoutLegacyRoomBlock(old); got != "@智能体视图重构 看看这个问题" {
		t.Fatalf("bubble %q", got)
	}
	if got := withoutLegacyRoomBlock("[room] is a word"); got != "[room] is a word" {
		t.Fatalf("plain words lost: %q", got)
	}
}

// THE UX AUDIT (owner 12-16: inputbox出现的时机，@的交互，语音): an @ after Chinese words is an @, an
// email is not; dictation that opens with a name addresses it; 🔊 reads an @'d agent's reply.
func TestRoomAuditAtVoiceAndFoot(t *testing.T) {
	dockMergedOn = true // the shipped dock
	t.Cleanup(func() { dockMergedOn = false })
	s, _, tt, _, cancel := roomChatStore(t)
	defer cancel()
	rows := s.promptRows()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	if got := roomRecipients("看一下@Reviewer，登录那块", rows); len(got) != 1 || got[0].id != reviewer.ID {
		t.Fatalf("an @ after Chinese words: %+v", got)
	}
	if got := roomRecipients("mail me at a@Reviewer.com", rows); len(got) != 0 {
		t.Fatalf("an email read as an @: %+v", got)
	}
	if p := pendingName("看一下@Rev", []string{"Reviewer"}, nil); p == nil || p.query != "Rev" {
		t.Fatalf("no list for an @ after Chinese words: %+v", p)
	}
	for in, want := range map[string]string{
		"Reviewer，看一下登录":     "@Reviewer 看一下登录",
		"艾特 reviewer 看一下":    "@Reviewer 看一下",
		"随便说一句":              "随便说一句",
		"Reviewers are slow": "Reviewers are slow",
	} {
		if got := s.roomSpokenAt(in); got != want {
			t.Fatalf("dictated %q: %q, want %q", in, got, want)
		}
	}
	if got := roomFate("offline", true); got != "asleep · wakes" {
		t.Fatalf("fate %q", got)
	}

	// 🔊: the @'d agent's reply is read once it comes, not one it had before the @.
	s.pr.voice.on = true
	s.roomAwait = map[string]string{reviewer.ID: ""}
	old := "earlier reply"
	if !s.roomHeardActivity(Activity{TerminalID: reviewer.ID, Phase: "replied", Reply: &old}) || s.pr.voice.reading {
		t.Fatal("an old reply was read")
	}
	s.roomHeardActivity(Activity{TerminalID: reviewer.ID, Phase: "thinking"})
	fresh := "done"
	s.roomHeardActivity(Activity{TerminalID: reviewer.ID, Phase: "replied", Reply: &fresh})
	if _, still := s.roomAwait[reviewer.ID]; still {
		t.Fatal("the reply was not taken for reading")
	}

	// The feed keeps clear of the box and the capsule, and a scroll up lets go of the foot.
	if s.chatFootH(1180) <= chatFoot(1180) {
		t.Fatal("the room's foot does not clear the box")
	}
	tt.Frame()
	tt.Frame()
	s.chatScroll.Y = 0
	s.chatFootMaxY = 500
	tt.Frame()
	if s.chatScroll.Y != 0 && s.chatScroll.MaxY > 0 {
		t.Fatalf("a scroll up was pulled back to the foot: %v", s.chatScroll.Y)
	}
}

// refusingRoom is a machine that keeps no room the box may use: an older Mac, a guest's view.
type refusingRoom struct{ *roomSource }

func (r *refusingRoom) RoomLogList(context.Context, string, int) ([]source.RoomLogEntry, error) {
	return nil, &api.HTTPError{Status: 404, Body: "not found"}
}

// Where the machine refuses the room, the box is as it was before it (a phone on an older Mac).
func TestRoomOffWhereTheMachineRefusesIt(t *testing.T) {
	s, room, tt, pump, cancel := roomChatStore(t)
	defer cancel()
	s.src = &refusingRoom{room}
	s.room = roomChat{}
	tt.Frame()
	pump("the refusal", func() bool { tt.Frame(); return s.room.refused })
	if s.roomChatOn() {
		t.Fatal("the box still talks to a room the machine refuses")
	}
}

// Owner 12-17: a phone's tall screenshot stood in a wide grey box with a hairline.
// Shown, a picture takes its own shape within the timeline's bounds.
func TestAChatPictureTakesItsOwnShape(t *testing.T) {
	if w, h := chatPictureBox(&picture{}); w != 160 || h != 110 {
		t.Fatalf("waiting box %vx%v", w, h)
	}
	tall := &picture{state: picShown, w: 1080, h: 2340}
	if w, h := chatPictureBox(tall); h != chatPicMaxH || w < 91 || w > 93 {
		t.Fatalf("a phone screenshot stands %vx%v, want about 92x%v", w, h, chatPicMaxH)
	}
	wide := &picture{state: picShown, w: 2880, h: 1800}
	if w, h := chatPictureBox(wide); w != chatPicMaxW || h < 137 || h > 138 {
		t.Fatalf("a Mac screenshot stands %vx%v", w, h)
	}
	small := &picture{state: picShown, w: 40, h: 30}
	if w, h := chatPictureBox(small); w != 40 || h != 30 {
		t.Fatalf("a small picture was blown up: %vx%v", w, h)
	}
}

// THE FEED SCROLLS (owner 12-17: 这个视图没法上下滚动了): a touchpad's small steps up leave the foot
// and stay where they went, down comes back, and a new message pulls the feed down only while it
// sits at its foot.
func TestRoomFeedScrollsUpAndDown(t *testing.T) {
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, _, tt, _, cancel := roomChatStore(t)
	defer cancel()
	ws := s.openWorkspace()
	now := float64(time.Now().UnixMilli())
	var es []source.RoomLogEntry
	for i := 1; i <= 40; i++ {
		es = append(es, source.RoomLogEntry{ID: int64(i), At: now + float64(i), Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: fmt.Sprintf("第 %d 句", i)})
	}
	s.room = roomChat{ws: ws.ID, at: time.Now(), entries: es}
	for i := 0; i < 6; i++ {
		tt.Advance(50 * time.Millisecond)
		tt.Frame()
	}
	if s.chatScroll.MaxY <= 0 {
		t.Fatal("the feed does not overflow")
	}
	foot := s.chatScroll.MaxY
	x, y := float32(700), float32(400)
	for i := 0; i < 12; i++ { // a touchpad: many small steps
		tt.Scroll(x, y, 0, -8)
		tt.Frame()
	}
	tt.Frame()
	up := s.chatScroll.Y
	if up > foot-60 {
		t.Fatalf("small steps up were pulled back: y %v, foot %v", up, foot)
	}
	tt.Frame()
	tt.Frame()
	if s.chatScroll.Y != up {
		t.Fatalf("the feed drifted from where it was left: %v → %v", up, s.chatScroll.Y)
	}
	// A new message while up there does not yank the feed down.
	s.room.entries = append(s.room.entries, source.RoomLogEntry{ID: 41, At: now + 41, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "新的一句"})
	tt.Frame()
	tt.Frame()
	if s.chatScroll.Y > up+1 {
		t.Fatalf("a new message pulled the feed down from %v to %v", up, s.chatScroll.Y)
	}
	for i := 0; i < 40; i++ {
		tt.Scroll(x, y, 0, 30)
		tt.Frame()
	}
	if s.chatScroll.Y < s.chatScroll.MaxY-2 {
		t.Fatalf("scrolling down did not reach the foot: %v of %v", s.chatScroll.Y, s.chatScroll.MaxY)
	}
	// Back at the foot, the next message keeps it there.
	s.room.entries = append(s.room.entries, source.RoomLogEntry{ID: 42, At: now + 42, Kind: "say", From: source.RoomLogPerson{Name: "You"}, Text: "又一句"})
	for i := 0; i < 4; i++ {
		tt.Frame()
	}
	if s.chatScroll.Y < s.chatScroll.MaxY-2 {
		t.Fatalf("at the foot, a new message left the feed short: %v of %v", s.chatScroll.Y, s.chatScroll.MaxY)
	}
}
