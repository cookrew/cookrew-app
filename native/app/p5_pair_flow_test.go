package app

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// p5PairFake is the watch's fake with the phone's pair channels and the
// account's join code and profile (phone-pair:*, account:joinCode / profile).
type p5PairFake struct {
	*watchFake
	mu       sync.Mutex
	waiting  string // phone-pair:waiting's answer
	answer   string // phone-pair:answer's
	remove   string // phone-pair:remove's
	desktops []string
	calls    []string
}

func (f *p5PairFake) log(s string) { f.mu.Lock(); f.calls = append(f.calls, s); f.mu.Unlock() }
func (f *p5PairFake) last() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.calls) == 0 {
		return ""
	}
	return f.calls[len(f.calls)-1]
}
func (f *p5PairFake) get(s *string) string { f.mu.Lock(); defer f.mu.Unlock(); return *s }

func (f *p5PairFake) PhonePairInvite(_ context.Context, current string) (json.RawMessage, error) {
	f.log("phone-invite " + current)
	return json.RawMessage(fmt.Sprintf(`{"ok":true,"code":"ph4n 3c0d","expiresAt":%d,"url":"u"}`, time.Now().Add(5*time.Minute).UnixMilli())), nil
}
func (f *p5PairFake) PhonePairWaiting(context.Context) (json.RawMessage, error) {
	return json.RawMessage(f.get(&f.waiting)), nil
}
func (f *p5PairFake) PhonePairAnswer(_ context.Context, id string, same bool) (json.RawMessage, error) {
	f.log(fmt.Sprint("answer ", id, " ", same))
	return json.RawMessage(f.get(&f.answer)), nil
}
func (f *p5PairFake) PhonePairClear(context.Context) (json.RawMessage, error) {
	f.log("clear")
	return json.RawMessage(`null`), nil
}
func (f *p5PairFake) PhonePairRemove(_ context.Context, id, current string) (json.RawMessage, error) {
	f.log("remove " + id + " " + current)
	return json.RawMessage(f.get(&f.remove)), nil
}
func (f *p5PairFake) AccountStatus(context.Context) (source.AccountStatus, error) {
	var st source.AccountStatus
	st.Username = "fixture"
	return st, nil
}
func (f *p5PairFake) AccountCall(_ context.Context, name string, args ...any) (json.RawMessage, error) {
	switch name {
	case "joinCode":
		f.log(fmt.Sprint("join ", args[0]))
		return json.RawMessage(fmt.Sprintf(`{"ok":true,"value":{"code":"KQ7M2XPD","expiresAt":%d,"url":"u"}}`, time.Now().Add(5*time.Minute).UnixMilli())), nil
	case "profile":
		f.mu.Lock()
		defer f.mu.Unlock()
		devices := []map[string]any{}
		for i, name := range f.desktops {
			devices = append(devices, map[string]any{"id": fmt.Sprint("d", i), "kind": "desktop", "name": name})
		}
		devices = append(devices, map[string]any{"id": "p", "kind": "phone", "name": "A phone"})
		raw, _ := json.Marshal(map[string]any{"ok": true, "value": map[string]any{"devices": devices}})
		return raw, nil
	}
	return json.RawMessage(`{"ok":false,"reason":"unknown"}`), nil
}

func p5RunPair(t *testing.T, f *p5PairFake) (*Store, func(string), func(string, func() bool), func(string) bool) {
	f.watchFake.accountSource = &accountSource{fx: loadFixture(t)}
	s, tt, settle, wait := runWatchOn(t, f)
	s.update(func() {
		s.account.status.Username = "fixture"
		s.openNewDevice()
	})
	settle()
	return s, func(label string) { t.Helper(); click(t, tt, settle, label) }, wait, tt.HasText
}

// A computer: no password for a passwordless account, the code, and the
// account's new desktop read in as it joins.
func TestP5PairComputerJoins(t *testing.T) {
	f := &p5PairFake{watchFake: &watchFake{account: "passwordless", pending: `[]`, waiting: `[]`}, desktops: []string{"Studio Mac"}}
	s, press, wait, has := p5RunPair(t, f)
	press("A computer")
	wait("no password", func() bool { return !s.teams.device.needsPassword })
	press("SHOW A PAIR CODE")
	wait("the code", func() bool { return has("KQ7M-2XPD") && has("PAIR A COMPUTER") })
	if f.last() != "join " {
		t.Fatalf("minted with %q", f.last())
	}
	wait("first read", func() bool { return s.teams.device.pairing.known != nil })
	f.mu.Lock()
	f.desktops = append(f.desktops, "Denis’s MacBook")
	f.mu.Unlock()
	wait("joined", func() bool { return has("Denis’s MacBook joined your account.") && has("DONE") })
	press("DONE")
	if s.teams.device != nil || f.last() != "clear" {
		t.Fatalf("DONE: dialog %v, last call %q", s.teams.device, f.last())
	}
}

// A phone: its six words, NOT THE SAME with a stranger that joined, and the
// stranger removed under the password.
func TestP5PairPhoneStranger(t *testing.T) {
	f := &p5PairFake{watchFake: &watchFake{account: "passwordless", pending: `[]`, waiting: `[]`}, waiting: `null`,
		answer: `{"ok":false,"joined":"Pixel İ9"}`, remove: `{"ok":false,"message":"Wrong password 🙅"}`}
	s, press, wait, has := p5RunPair(t, f)
	press("A phone")
	press("SHOW A PAIR CODE")
	wait("the code", func() bool { return has("PH4N-3C0D") && has("Waiting for the phone…") })
	f.mu.Lock()
	f.waiting = `{"deviceId":"p9","name":"Pixel İ9","words":["İpek","中文","apple","🙂","river","stone"]}`
	f.mu.Unlock()
	wait("the words", func() bool {
		return has("İpek 中文 apple 🙂 river stone") && has(p5PairWords+" "+p5PairWordsFrom("Pixel İ9"))
	})
	press("NOT THE SAME")
	wait("the stranger", func() bool { return has(p5PairDroppedJoined("Pixel İ9")) && has("REMOVE IT") })
	if f.last() != "answer p9 false" {
		t.Fatalf("answered %q", f.last())
	}
	s.update(func() { s.teams.device.pairing.remove.password = "pw İ" })
	wait("typed", func() bool { return s.teams.device.pairing.remove.password != "" })
	press("REMOVE IT")
	wait("refused", func() bool { return has("Wrong password 🙅") })
	f.mu.Lock()
	f.remove = `{"ok":true}`
	f.mu.Unlock()
	s.update(func() { s.teams.device.pairing.remove.password = "pw2" })
	wait("typed", func() bool { return s.teams.device.pairing.remove.password != "" })
	press("REMOVE IT")
	wait("removed", func() bool { return has(p5PairRemoved("Pixel İ9")) })
	press(p5PairAgain)
	wait("back to the tiles", func() bool { return has("SHOW A PAIR CODE") && s.teams.device.pairing == nil })
}

// A phone kept: SAME WORDS ON THE PHONE.
func TestP5PairPhoneKept(t *testing.T) {
	f := &p5PairFake{watchFake: &watchFake{account: "passwordless", pending: `[]`, waiting: `[]`},
		waiting: `{"deviceId":"p1","name":null,"words":["a","b","c","d","e","f"]}`, answer: `{"ok":true}`}
	_, press, wait, has := p5RunPair(t, f)
	press("A phone")
	press("SHOW A PAIR CODE")
	wait("the words", func() bool { return has("a b c d e f") && has(p5PairWords) })
	press(p5PairSame)
	wait("kept", func() bool { return has(p5PairPhoneOK) })
	if f.last() != "answer p1 true" {
		t.Fatalf("answered %q", f.last())
	}
}
