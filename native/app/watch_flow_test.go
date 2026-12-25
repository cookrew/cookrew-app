package app

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The desktop window's M13 calls exist; the console's are the watch's pairing only.
var (
	_ source.Watch        = (*source.Owner)(nil)
	_ source.WatchSeal    = (*source.Owner)(nil)
	_ source.SealPeers    = (*source.Owner)(nil)
	_ source.SandboxShare = (*source.Owner)(nil)
	_ source.Watch        = (*source.Remote)(nil)
)

// watchFake is the demo cast with a watch to pair, its words, a computer
// waiting, and two sandboxes to share into. Every call is noted.
type watchFake struct {
	*accountSource
	mu       sync.Mutex
	calls    []string
	account  string
	claims   int
	paired   bool
	invite   string // the JSON watch:invite answers
	code     string // the JSON watch:code answers
	pending  string // the JSON watch:seal-pending answers
	confirm  string
	waiting  string // the JSON seal:peers-waiting answers
	peerSaid string
	start    []string // share:start answers, in turn
	options  []map[string]any
}

func (f *watchFake) note(s string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, s)
}

func (f *watchFake) called() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.calls...)
}

func (f *watchFake) set(fn func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn()
}

func (f *watchFake) WatchState(context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.RawMessage(fmt.Sprintf(`{"paired":%v,"pending":null,"account":%q,"sealed":true,"claims":%d}`, f.paired, f.account, f.claims)), nil
}
func (f *watchFake) WatchCode(context.Context) (json.RawMessage, error) {
	f.note("code")
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.RawMessage(f.code), nil
}
func (f *watchFake) WatchInvite(_ context.Context, current string) (json.RawMessage, error) {
	f.note("invite " + current)
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.RawMessage(f.invite), nil
}
func (f *watchFake) WatchForget(context.Context) (json.RawMessage, error) {
	f.note("forget")
	f.set(func() { f.paired = false })
	return json.RawMessage(`true`), nil
}
func (f *watchFake) WatchSealPending(context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.RawMessage(f.pending), nil
}
func (f *watchFake) WatchSealConfirm(_ context.Context, id, x string) (json.RawMessage, error) {
	f.note("confirm " + id + " " + x)
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.RawMessage(f.confirm), nil
}
func (f *watchFake) WatchSealForget(_ context.Context, id string) (json.RawMessage, error) {
	f.note("seal-forget " + id)
	f.set(func() { f.pending = `[]` })
	return json.RawMessage(`true`), nil
}
func (f *watchFake) SealPeerCompare(_ context.Context, id string) (json.RawMessage, error) {
	f.note("compare " + id)
	return json.RawMessage(`true`), nil
}
func (f *watchFake) SealPeersWaiting(context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.RawMessage(f.waiting), nil
}
func (f *watchFake) SealPeerAnswer(_ context.Context, id, answer string) (json.RawMessage, error) {
	f.note("peer " + id + " " + answer)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.waiting = `[]`
	return json.RawMessage(f.peerSaid), nil
}
func (f *watchFake) AccountMachines(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"machines":[
		{"id":"SB-2","name":"beta 🧪","online":false,"current":false,"workspaces":[],"sandbox":{"by":"me","at":1}},
		{"id":"here","name":"Aaa this Mac","online":true,"current":true,"workspaces":[],"sandbox":{"by":"me","at":1}},
		{"id":"mac2","name":"Plain desktop Ω","online":true,"current":false,"workspaces":[]},
		{"id":"sb-1","name":"Alpha İ","online":true,"current":false,"workspaces":[],"sandbox":{"by":"me","at":1}}]}`), nil
}
func (f *watchFake) SandboxShareStart(_ context.Context, ws, device string, options map[string]any) (json.RawMessage, error) {
	f.note("start " + ws + " " + device)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.options = append(f.options, options)
	answer := f.start[0]
	f.start = f.start[1:]
	return json.RawMessage(answer), nil
}
func (f *watchFake) SandboxShareList(_ context.Context, ws string) (json.RawMessage, error) {
	return json.RawMessage(`[{"deviceId":"sb-2","slug":"x-abcdef","dir":"/home/user/work/x-abcdef","sharedAt":1,"appliedAt":null}]`), nil
}
func (f *watchFake) SandboxSharePatch(_ context.Context, ws, device string) (json.RawMessage, error) {
	f.note("patch " + device)
	return json.RawMessage(`{"ok":true,"reviewId":"rv1","files":[{"path":"src/中文.go","adds":3,"dels":1},{"path":"logo.png","adds":null,"dels":null}],"text":"diff --git a/src/中文.go\n+İ","cut":false,"baseChanged":true}`), nil
}
func (f *watchFake) SandboxShareApply(_ context.Context, ws, device, review string) (json.RawMessage, error) {
	f.note("apply " + device + " " + review)
	return json.RawMessage(`{"ok":true,"how":"3way","files":2}`), nil
}

func runWatch(t *testing.T, f *watchFake) (*Store, *ui.Tester, func(), func(string, func() bool)) {
	f.accountSource = &accountSource{fx: loadFixture(t)}
	return runWatchOn(t, f)
}

// runWatchOn runs a Store on src (a watchFake, or one built on it).
func runWatchOn(t *testing.T, src source.Source) (*Store, *ui.Tester, func(), func(string, func() bool)) {
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*20*time.Second)
	t.Cleanup(cancel)
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 900)
	settle := func() {
		for {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(200 * time.Millisecond):
				tt.Frame()
				return
			}
		}
	}
	wait := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(testSlow * 8 * time.Second)
		for !ok() {
			if time.Now().After(deadline) {
				t.Fatalf("waiting for %s: %q", what, tt.Texts())
			}
			settle()
		}
	}
	settle()
	return s, tt, settle, wait
}

const sixWordsJSON = `[{"deviceId":"w1","x":"KEY","words":["İpek","中文","apple","🙂","river","stone"]}]`

// One pair code (dev 0.6.109): New device → A watch → the account's password →
// SHOW A PAIR CODE, the code in the dialog, the watch counted in, its six words.
func TestWatchPairWithTheAccountCode(t *testing.T) {
	f := &watchFake{account: "password", pending: sixWordsJSON, confirm: `false`, waiting: `[]`}
	s, tt, settle, wait := runWatch(t, f)
	s.update(func() {
		s.account.status.Username = "fixture"
		s.openNewDevice()
	})
	settle()
	click(t, tt, settle, "A watch")
	wait("the password field", func() bool { return tt.HasText("SHOW A PAIR CODE") && tt.HasText(p5PairConsequence["watch"]) })
	f.set(func() {
		f.invite = fmt.Sprintf(`{"ok":true,"code":"joinİ7q2","expiresAt":%d,"claims":0}`, time.Now().Add(5*time.Minute).UnixMilli())
	})
	click(t, tt, settle, "SHOW A PAIR CODE")
	wait("the password asked", func() bool { return tt.HasText("Type your account password first.") })
	click(t, tt, settle, p5PairPassword)
	tt.Type("İ密码🙂 pass")
	tt.Frame()
	click(t, tt, settle, "SHOW A PAIR CODE")
	wait("the code", func() bool { return tt.HasText("JOIN-İ7Q2") })
	if got := f.called(); got[len(got)-1] != "invite İ密码🙂 pass" {
		t.Fatalf("calls %q", got)
	}
	if !tt.HasText("PAIR A WATCH") || !tt.HasText(p5PairWhere["watch"]) ||
		!regexp.MustCompile(`(5:00|4:5\d) left · works once · Waiting for the watch…`).MatchString(strings.Join(tt.Texts(), "\n")) {
		t.Fatalf("code pane: %q", tt.Texts())
	}
	f.set(func() { f.claims = 1 })
	wait("paired", func() bool { return tt.HasText(p5PairWatchOK) })
	wait("the six words", func() bool { return tt.HasText("İpek 中文 apple 🙂 river stone") })
	click(t, tt, settle, "SAME WORDS ON THE WATCH")
	wait("the refusal", func() bool { return tt.HasText(watchKeyChanged) })
	if got := f.called(); got[len(got)-1] != "confirm w1 KEY" {
		t.Fatalf("calls %q", got)
	}
	click(t, tt, settle, "NOT THE SAME")
	wait("the words gone", func() bool { return !tt.HasText("İpek 中文 apple 🙂 river stone") })
	click(t, tt, settle, "DONE")
	if s.teams.device != nil {
		t.Fatal("DONE left the dialog open")
	}
}

func TestWatchPairRefusalAndSixDigits(t *testing.T) {
	f := &watchFake{account: "password", invite: `{"ok":false,"reason":"bad_credentials"}`, pending: `[]`, waiting: `[]`}
	s, tt, settle, wait := runWatch(t, f)
	s.update(func() { s.openWatchPair(false) })
	wait("the sheet", func() bool { return tt.HasText("GET A CODE") })
	click(t, tt, settle, "Password")
	tt.Type("nope")
	tt.Frame()
	tt.Key(0, ui.KeyEnter)
	wait("the refusal", func() bool { return tt.HasText("That password isn't right.") })
	f.set(func() {
		f.code = fmt.Sprintf(`{"code":"482193","expiresAt":%d,"bases":[{"kind":"relay","url":"https://x.cookrew.dev"},{"kind":"lan","url":"http://192.168.1.4:8639"}],"claims":2}`, time.Now().Add(90*time.Second).UnixMilli())
	})
	click(t, tt, settle, "USE SIX DIGITS")
	wait("the digits", func() bool { return tt.HasText("482 193") })
	if !tt.HasText("192.168.1.4 · 1:30 left") && !tt.HasText("192.168.1.4 · 1:29 left") {
		t.Fatalf("digits: %q", tt.Texts())
	}
	// A code that has run out says START AGAIN, and that is the ask pane.
	s.update(func() { s.m13.watch.digits.ExpiresAt = float64(time.Now().Add(-time.Second).UnixMilli()) })
	wait("run out", func() bool { return tt.HasText("START AGAIN") })
	click(t, tt, settle, "START AGAIN")
	if !tt.HasText("GET A CODE") {
		t.Fatalf("again: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	settle()
	if s.m13.watch != nil {
		t.Fatal("Escape left the sheet open")
	}
}

func TestWatchRowsForgetTakesTwoTaps(t *testing.T) {
	f := &watchFake{account: "none", paired: true, pending: `[]`, waiting: `[]`}
	s, _, settle, wait := runWatch(t, f)
	var rows []watchRow
	read := func() { s.update(func() { rows = s.watchRows() }); settle() }
	wait("the rows", func() bool { read(); return len(rows) == 2 })
	if rows[0].Label != "Apple Watch…" || rows[1].Label != "Forget the watch" || !rows[1].KeepOpen {
		t.Fatalf("rows %+v", rows)
	}
	s.update(rows[1].Do)
	read()
	if rows[1].Label != "Tap again to forget it" {
		t.Fatalf("first tap: %+v", rows)
	}
	s.update(rows[1].Do)
	wait("forgotten", func() bool { read(); return len(rows) == 1 })
	if got := f.called(); got[len(got)-1] != "forget" {
		t.Fatalf("calls %q", got)
	}
}

func TestSealPeerWordsBlockedInPart(t *testing.T) {
	f := &watchFake{pending: `[]`, peerSaid: `false`,
		waiting: `[{"deviceId":"İ中🙂device-123456","mine":["one","two","三","four","five","six"],"theirs":["seven","eight","nine","ten","İleven","twelve"]}]`}
	_, tt, settle, wait := runWatch(t, f)
	wait("the sheet", func() bool { return tt.HasText("Another of your computers") })
	for _, line := range []string{peerIntro("İ中🙂device-123456"), "one two 三 four five six", "seven eight nine ten İleven twelve", peerPressNote} {
		if !tt.HasText(line) {
			t.Fatalf("missing %q: %q", line, tt.Texts())
		}
	}
	click(t, tt, settle, "NOT THE SAME")
	wait("blocked in part", func() bool { return tt.HasText(blockedPartly) })
	if got := f.called(); got[len(got)-1] != "peer İ中🙂device-123456 not-same" {
		t.Fatalf("calls %q", got)
	}
	click(t, tt, settle, "OK")
	if tt.HasText(blockedPartly) || tt.HasText("Another of your computers") {
		t.Fatalf("still shown: %q", tt.Texts())
	}
}

func TestSandboxShareAndBringBack(t *testing.T) {
	f := &watchFake{pending: `[]`, waiting: `[]`, start: []string{
		`{"ok":false,"why":"That sandbox already has this workspace.","exists":true}`,
		`{"ok":true,"dir":"/home/user/work/x-abcdef","workspaceId":"w","cardId":null,"files":1,"skipped":2}`,
	}}
	s, tt, settle, wait := runWatch(t, f)
	s.update(func() { s.openSandboxShare("ws1", "中文 İ ws") })
	wait("the devices", func() bool { return tt.HasText("Alpha İ") && tt.HasText("SHARE AGAIN") })
	if !tt.HasText(`"中文 İ WS" IN A SANDBOX`) || tt.HasText("Plain desktop Ω") || tt.HasText("Aaa this Mac") || !tt.HasText(" · offline") {
		t.Fatalf("sheet: %q", tt.Texts())
	}
	if got := s.m13.share.devices; got[0].Name != "Alpha İ" || got[1].Name != "beta 🧪" {
		t.Fatalf("order %+v", got)
	}
	click(t, tt, settle, shareCopy["task"])
	tt.Type("  fix İ 中文  ")
	tt.Frame()
	click(t, tt, settle, "SHARE")
	wait("asked to replace", func() bool { return tt.HasText("REPLACE") })
	click(t, tt, settle, "REPLACE")
	wait("shared", func() bool { return tt.HasText("Shared 1 file into /home/user/work/x-abcdef. 2 links left out.") })
	f.mu.Lock()
	opts := append([]map[string]any{}, f.options...)
	f.mu.Unlock()
	if len(opts) != 2 || opts[0]["task"] != "fix İ 中文" || opts[0]["replace"] != nil || opts[1]["replace"] != true {
		t.Fatalf("options %+v", opts)
	}
	click(t, tt, settle, "CHANGES")
	wait("the review", func() bool { return tt.HasText("src/中文.go") })
	for _, line := range []string{"CHANGES FROM BETA 🧪", changesBaseChanged, "+3", "−1", "bin"} {
		if !tt.HasText(line) {
			t.Fatalf("missing %q: %q", line, tt.Texts())
		}
	}
	click(t, tt, settle, "APPLY")
	wait("applied", func() bool {
		return tt.HasText("Applied to 2 files, merged with your changes. Nothing was committed: review it in git.")
	})
	if got := f.called(); got[len(got)-1] != "apply SB-2 rv1" {
		t.Fatalf("calls %q", got)
	}
	tt.Key(0, ui.KeyEscape)
	settle()
	if s.m13.share == nil || s.m13.share.review != nil {
		t.Fatal("Escape on the review should go back to the sheet")
	}
	tt.Key(0, ui.KeyEscape)
	settle()
	if s.m13.share != nil {
		t.Fatal("Escape left the sheet open")
	}
}
