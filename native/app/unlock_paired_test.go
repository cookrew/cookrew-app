package app

import (
	"context"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// pairedMac is the Mac's door as a paired device reaches it (main/remote-unlock.ts,
// unlock-remembered.ts): a typed password that asks to be remembered gets an id, and
// a box holding a live id unlocks with no password typed.
type pairedMac struct {
	key      *ecdh.PrivateKey
	password string
	live     map[string]bool
	sent     []map[string]any
	forgot   []string
}

func newPairedMac() *pairedMac {
	key, _ := ecdh.X25519().GenerateKey(rand.Reader)
	return &pairedMac{key: key, password: "hunter2 中", live: map[string]bool{}}
}

func (m *pairedMac) opened(t *testing.T, sealed, info string) map[string]any {
	t.Helper()
	mine, box, _ := strings.Cut(sealed, ".")
	pub, err := x25519Of(decodeBase64Url(mine))
	if err != nil {
		t.Fatalf("sender key: %v", err)
	}
	shared, _ := m.key.ECDH(pub)
	bits, _ := hkdf.Key(sha256.New, shared, []byte{}, "cookrew-relay/1 body "+info, 32)
	plain, err := gcmOf(bits).Open(nil, zeroIV, decodeBase64Url(box), nil)
	if err != nil {
		t.Fatalf("did not open under %s: %v", info, err)
	}
	var msg map[string]any
	json.Unmarshal(plain, &msg)
	return msg
}

type pairedDoor struct {
	t   *testing.T
	mac *pairedMac
}

func (d pairedDoor) Begin(context.Context) (unlockBegin, error) {
	return unlockBegin{OK: true, Key: spkiOf(d.mac.key.PublicKey()), Challenge: "ch-1", Remember: 1}, nil
}

func (d pairedDoor) Send(_ context.Context, sealed string) (unlockAnswer, error) {
	m := d.mac
	msg := m.opened(d.t, sealed, unlockInfo)
	m.sent = append(m.sent, msg)
	password := msg["p"]
	if box, ok := msg["b"].(string); ok {
		in := m.opened(d.t, box, rememberInfo)
		if id, _ := in["r"].(string); !m.live[id] {
			return unlockAnswer{Outcome: "forgotten", Error: "This Mac no longer takes the password this device remembered. Type it again."}, nil
		}
		password = in["p"]
	}
	if password != m.password {
		return unlockAnswer{Outcome: "wrong", Error: "Wrong password."}, nil
	}
	if msg["m"] == float64(1) {
		id := fmt.Sprintf("id-%d", len(m.live)+1)
		m.live[id] = true
		return unlockAnswer{OK: true, Outcome: "unlocked", Remembered: &id}, nil
	}
	return unlockAnswer{OK: true, Outcome: "unlocked"}, nil
}

func (pairedDoor) SealedV2() bool { return true }

func (d pairedDoor) Forget(_ context.Context, id string) (bool, error) {
	d.mac.forgot = append(d.mac.forgot, id)
	delete(d.mac.live, id)
	return true, nil
}

// pairedDeps is what the unlock sheet holds away from the Mac, on a device that keeps things.
func pairedDeps(t *testing.T, mac *pairedMac, kept *console.MemKV, code string) unlockDeps {
	s := &Store{Kept: kept, RunKept: runOf(kept), MachineID: "mac-1"}
	return unlockDeps{door: pairedDoor{t, mac}, vault: s.useVault(), codeID: codeLabel(code), paired: true}
}

// runOf is the app's memory for this run, one per lasting storage in these tests: entering
// the machine again makes a new store over the same two.
var runs = map[*console.MemKV]*console.MemKV{}

func runOf(kept *console.MemKV) *console.MemKV {
	if runs[kept] == nil {
		runs[kept] = &console.MemKV{}
	}
	return runs[kept]
}

const pairedCode = "Q29va3Jld0Nvbm5lY3RDb2RlRm9yVGhpc0Jyb3dzZXI"

// Pairing is where the Mac was checked: inside its session the key is taken as it comes,
// with no words to compare, and a key that later differs still stops everything.
func TestPairedUnlockComparesNoWords(t *testing.T) {
	mac, kept := newPairedMac(), &console.MemKV{}
	ctx := context.Background()
	p, err := prepareUnlock(ctx, pairedDeps(t, mac, kept, pairedCode))
	if err != nil || p.Kind != "ready" || p.Trust != "same" {
		t.Fatalf("prepared %+v %v", p, err)
	}
	words, _ := wordsOfKey(p.Key)
	for _, l := range unlockSheetLines(unlockSheetProps{Trust: p.Trust, Words: words, CanRemember: p.Rememberable}) {
		if l.Role == "words" || strings.Contains(l.Text, "check these words") {
			t.Fatalf("a paired device was shown words to compare: %q", l.Text)
		}
	}
	if pin, _ := kept.Get(unlockPinKey("mac-1")); pin != spkiOf(mac.key.PublicKey()) {
		t.Fatalf("the key was not kept: %q", pin)
	}

	// Another key answers after a restart of the app: nothing goes out until the reader judges it.
	first := p.Key
	mac.key, _ = ecdh.X25519().GenerateKey(rand.Reader)
	again := pairedDeps(t, mac, kept, pairedCode)
	if p, _ = prepareUnlock(ctx, again); p.Trust != "changed" {
		t.Fatalf("a changed key reads %q", p.Trust)
	}
	pw := mac.password
	if r, _ := runUnlock(ctx, again, first, &pw, false); r.Kind != "changed" || len(mac.sent) != 0 {
		t.Fatalf("result %+v, %d sent", r, len(mac.sent))
	}
}

// Away from a pairing the first sight of a key is still said, as before.
func TestUnpairedUnlockStillSaysFirstTime(t *testing.T) {
	mac := newPairedMac()
	p, err := prepareUnlock(context.Background(), unlockDeps{door: pairedDoor{t, mac}, vault: newUnlockVault(), plainRemember: true})
	if err != nil || p.Trust != "new" {
		t.Fatalf("prepared %+v %v", p, err)
	}
}

// Remember, on a paired device: the Mac issues an id, the device holds a box only the Mac
// opens, and the next unlock, after the machine was left and entered again, types nothing.
// The box is in memory alone: lasting storage never sees it, and a new run starts without it.
func TestPairedRememberLastsTheRun(t *testing.T) {
	mac, kept := newPairedMac(), &console.MemKV{}
	ctx := context.Background()
	deps := pairedDeps(t, mac, kept, pairedCode)
	p, _ := prepareUnlock(ctx, deps)
	if !p.Rememberable || p.Saved {
		t.Fatalf("prepared %+v", p)
	}
	pw := mac.password
	if r, err := runUnlock(ctx, deps, p.Key, &pw, true); err != nil || r.Kind != "done" {
		t.Fatalf("typed: %+v %v", r, err)
	}
	if mac.sent[0]["m"] != float64(1) || mac.sent[0]["p"] != mac.password {
		t.Fatalf("typed message %v", mac.sent[0])
	}
	raw, _ := runOf(kept).Get(unlockBoxKey("mac-1"))
	if raw == "" || strings.Contains(raw, mac.password) || strings.Contains(raw, pairedCode) {
		t.Fatalf("held %q", raw)
	}
	for _, k := range kept.Keys() {
		if v, _ := kept.Get(k); k == unlockBoxKey("mac-1") || strings.Contains(v, raw) {
			t.Fatalf("the box reached lasting storage under %q", k)
		}
	}

	next := pairedDeps(t, mac, kept, pairedCode)
	p, _ = prepareUnlock(ctx, next)
	if !p.Saved || p.Trust != "same" {
		t.Fatalf("after a restart %+v", p)
	}
	lines := unlockSheetLines(unlockSheetProps{Trust: p.Trust, Saved: p.Saved, CanRemember: p.Rememberable})
	for _, l := range lines {
		if l.Role == "field:password" {
			t.Fatal("a remembered password is asked for again")
		}
	}
	if r, err := runUnlock(ctx, next, p.Key, nil, false); err != nil || r.Kind != "done" {
		t.Fatalf("remembered: %+v %v", r, err)
	}
	last := mac.sent[len(mac.sent)-1]
	if _, typed := last["p"]; typed || last["b"] == nil || last["c"] != "ch-1" {
		t.Fatalf("remembered message %v", last)
	}

	// The app started again: the same lasting storage, nothing in memory. The key is still
	// known, the password is asked for.
	fresh := &Store{Kept: kept, RunKept: &console.MemKV{}, MachineID: "mac-1"}
	started := unlockDeps{door: pairedDoor{t, mac}, vault: fresh.useVault(), codeID: codeLabel(pairedCode), paired: true}
	if p, _ = prepareUnlock(ctx, started); p.Saved || p.Trust != "same" {
		t.Fatalf("after a new start %+v", p)
	}
}

// A box an earlier build left in lasting storage is wiped, and is not used.
func TestPairedRememberWipesAStoredBox(t *testing.T) {
	mac, kept := newPairedMac(), &console.MemKV{}
	kept.Set(unlockBoxKey("mac-1"), `{"Box":"b","ID":"id-1","Code":"`+codeLabel(pairedCode)+`"}`)
	p, _ := prepareUnlock(context.Background(), pairedDeps(t, mac, kept, pairedCode))
	if p.Saved {
		t.Fatal("a box from lasting storage is offered")
	}
	if raw, _ := kept.Get(unlockBoxKey("mac-1")); raw != "" {
		t.Fatalf("the stored box was left: %q", raw)
	}
}

// The sheet says how long a paired device remembers: until the app is closed.
func TestPairedRememberSaysHowLong(t *testing.T) {
	has := func(p unlockSheetProps, text string) bool {
		for _, l := range unlockSheetLines(p) {
			if l.Text == text {
				return true
			}
		}
		return false
	}
	run := "Remember until Cookrew is closed. Anyone who can open Cookrew on this device can unlock this Mac until then."
	device := "Remember on this device. Anyone who can open Cookrew on it can then unlock this Mac."
	if p := (unlockSheetProps{Trust: "same", CanRemember: true, RememberRun: true}); !has(p, run) || has(p, device) {
		t.Fatal("a paired device's Remember does not say until when")
	}
	if p := (unlockSheetProps{Trust: "same", CanRemember: true}); !has(p, device) || has(p, run) {
		t.Fatal("the Mac's own page lost its sentence")
	}
	if !has(unlockSheetProps{Trust: "same", Saved: true, RememberRun: true}, "This device remembers the password until Cookrew is closed.") {
		t.Fatal("a held box is not said")
	}
}

// The Mac takes a box back on its own (its pairing rotated, this device's admission ended):
// the device drops it for good and asks for the password again.
func TestPairedRememberTheMacTookBack(t *testing.T) {
	mac, kept := newPairedMac(), &console.MemKV{}
	ctx := context.Background()
	deps := pairedDeps(t, mac, kept, pairedCode)
	p, _ := prepareUnlock(ctx, deps)
	pw := mac.password
	runUnlock(ctx, deps, p.Key, &pw, true)
	mac.live = map[string]bool{}

	next := pairedDeps(t, mac, kept, pairedCode)
	p, _ = prepareUnlock(ctx, next)
	r, _ := runUnlock(ctx, next, p.Key, nil, false)
	if r.Kind != "error" || !strings.Contains(r.Message, "no longer takes") {
		t.Fatalf("result %+v", r)
	}
	if raw, _ := runOf(kept).Get(unlockBoxKey("mac-1")); raw != "" {
		t.Fatalf("a refused box was kept: %q", raw)
	}
	if p, _ = prepareUnlock(ctx, pairedDeps(t, mac, kept, pairedCode)); p.Saved {
		t.Fatal("a refused box is offered again")
	}
}

// Forget tells the Mac, which then takes that box from nobody; and a box kept under
// another connect code is never sent.
func TestPairedRememberForgetAndAnotherCode(t *testing.T) {
	mac, kept := newPairedMac(), &console.MemKV{}
	ctx := context.Background()
	deps := pairedDeps(t, mac, kept, pairedCode)
	p, _ := prepareUnlock(ctx, deps)
	pw := mac.password
	runUnlock(ctx, deps, p.Key, &pw, true)

	other := pairedDeps(t, mac, kept, pairedCode+"x")
	if p, _ = prepareUnlock(ctx, other); p.Saved {
		t.Fatal("a box from another pairing is offered")
	}
	if raw, _ := runOf(kept).Get(unlockBoxKey("mac-1")); raw != "" {
		t.Fatalf("a box from another pairing was kept: %q", raw)
	}

	runUnlock(ctx, other, p.Key, &pw, true)
	if !forgetRemembered(ctx, other) || len(mac.forgot) != 1 || len(mac.live) != 1 {
		t.Fatalf("forgot %v live %v", mac.forgot, mac.live)
	}
	if raw, _ := runOf(kept).Get(unlockBoxKey("mac-1")); raw != "" {
		t.Fatalf("a forgotten box was kept: %q", raw)
	}
}

type forgetSource struct {
	unlockDoorSource
	ids []string
}

func (f *forgetSource) UnlockForget(_ context.Context, id string) (json.RawMessage, error) {
	f.ids = append(f.ids, id)
	return rawOf(map[string]any{"ok": true, "forgotten": true})
}

// The door away from the Mac: paired, it can remember and gives ids back; a door that is
// not inside the pairing's session does neither.
func TestDirectDoorPaired(t *testing.T) {
	src := &forgetSource{}
	paired := directDoor{src: src, paired: true}
	if told, err := paired.Forget(context.Background(), "id-1"); !told || err != nil || len(src.ids) != 1 || !paired.SealedV2() {
		t.Fatalf("told %v err %v ids %v", told, err, src.ids)
	}
	plain := directDoor{src: src}
	if told, _ := plain.Forget(context.Background(), "id-2"); told || len(src.ids) != 1 || plain.SealedV2() {
		t.Fatalf("an unpaired door forgot: %v", src.ids)
	}
}

// The sheet, away with the Mac's connect code, is the paired way: no words, the key kept.
func TestUseUnlockAwayIsPaired(t *testing.T) {
	src := newDeskSource(t, true)
	r, cancel := runDesk(t, src)
	defer cancel()
	kept := &console.MemKV{}
	r.s.Kept, r.s.MachineID = kept, "mac-1"
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.keepCode(src.code)
	kept.Set(console.SealPinKey("mac-1"), "2") // the relay sealed a session with that code
	r.s.openUnlockSheet(nil)
	r.poll("ready", func() bool { return r.s.use.unlock != nil && r.s.use.unlock.shown != nil })
	u := r.s.use.unlock
	if !u.deps.paired || !u.deps.door.SealedV2() || u.deps.codeID != codeLabel(src.code) || u.shown.trust != "same" {
		t.Fatalf("deps %+v shown %+v", u.deps, u.shown)
	}
	r.poll("the sheet", func() bool { return r.tt.HasText("Unlock this Mac") })
	if r.tt.HasText("First time from this device. When you are next at the Mac, check these words match its ⋯ menu:") {
		t.Fatalf("a paired device was shown words to compare: %q", r.tt.Texts())
	}
	if pin, _ := kept.Get(unlockPinKey("mac-1")); pin != spkiOf(src.macKey.PublicKey()) {
		t.Fatalf("kept pin %q", pin)
	}
	if codeLabel(src.code) == src.code || codeLabel("") != "" {
		t.Fatalf("label %q", codeLabel(src.code))
	}
}

// A code the relay has not sealed a session with yet is no proof of who answers: the key's
// words are still said, and nothing is remembered.
func TestUseUnlockAwayNotSealedYet(t *testing.T) {
	src := newDeskSource(t, true)
	r, cancel := runDesk(t, src)
	defer cancel()
	kept := &console.MemKV{}
	r.s.Kept, r.s.MachineID = kept, "mac-1"
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.keepCode(src.code)
	if r.s.pairedCode() != "" {
		t.Fatal("paired before the relay sealed anything")
	}
	r.s.openUnlockSheet(nil)
	r.poll("the words", func() bool {
		return r.tt.HasText("First time from this device. When you are next at the Mac, check these words match its ⋯ menu:")
	})
	u := r.s.use.unlock
	if u.deps.paired || u.deps.door.SealedV2() || u.deps.codeID != "" || u.shown.rememberable {
		t.Fatalf("deps %+v shown %+v", u.deps, u.shown)
	}
	if _, pinned := kept.Get(unlockPinKey("mac-1")); pinned {
		t.Fatal("a key was kept before anything was sent")
	}
}
