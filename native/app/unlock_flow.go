package app

import (
	"context"
	"crypto/ecdh"
	"encoding/json"
	"strings"
	"sync"
)

// Unlocking a Mac from away (use/unlock-flow.ts, use/unlock-vault.ts) and
// setting a browser up to (use/unlock-grant-flow.ts). The door is an
// interface: a page the Mac served itself asks it directly; anywhere else
// the password only travels inside the sealed session the connect code opens
// (unlockNeedsSeal without one).

type unlockBegin struct {
	OK        bool   `json:"ok"`
	Key       string `json:"key"`
	Challenge string `json:"challenge"`
	Remember  int    `json:"remember"`
	Error     string `json:"error"`
	Outcome   string `json:"outcome"`
}

type unlockAnswer struct {
	OK         bool    `json:"ok"`
	Outcome    string  `json:"outcome"`
	Remembered *string `json:"remembered"`
	Error      string  `json:"error"`
}

// unlockDoor is unlock-flow.ts · UnlockApi.
type unlockDoor interface {
	Begin(ctx context.Context) (unlockBegin, error)
	Send(ctx context.Context, sealed string) (unlockAnswer, error)
	// SealedV2 says the Mac can remember a password for this session (a box).
	SealedV2() bool
	// Forget gives the Mac a remembered box's id back; nil when it cannot be told.
	Forget(ctx context.Context, id string) (bool, error)
}

// ---- the vault (unlock-vault.ts): pins, a plain remembered password, a box

type rememberedBox struct{ Box, ID, Code string }

// unlockVault keeps what this device knows of each machine, for as long as it runs.
type unlockVault struct {
	mu     sync.Mutex
	pins   map[string]string
	secret map[string]string
	boxes  map[string]rememberedBox
	// save keeps a pin past this run (unlock_kept.go); nil keeps it only in memory.
	save func(machine, key string)
	// saveBox keeps a remembered box past this run, nil once it is dropped; nil keeps it only in memory.
	saveBox func(machine string, b *rememberedBox)
}

func newUnlockVault() *unlockVault {
	return &unlockVault{pins: map[string]string{}, secret: map[string]string{}, boxes: map[string]rememberedBox{}}
}

// trust is "new", "same" or "changed".
func (v *unlockVault) trust(machine, key string) string {
	v.mu.Lock()
	defer v.mu.Unlock()
	pinned, ok := v.pins[machine]
	switch {
	case !ok:
		return "new"
	case pinned == key:
		return "same"
	}
	return "changed"
}

func (v *unlockVault) pin(machine, key string) {
	v.mu.Lock()
	v.pins[machine] = key
	v.mu.Unlock()
	v.kept(machine, key)
}

func (v *unlockVault) kept(machine, key string) {
	if v.save != nil {
		v.save(machine, key)
	}
}

func (v *unlockVault) remember(machine, password string) {
	v.mu.Lock()
	v.secret[machine] = password
	v.mu.Unlock()
}

func (v *unlockVault) recall(machine string) (string, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	p, ok := v.secret[machine]
	return p, ok
}

func (v *unlockVault) forgetPassword(machine string) {
	v.mu.Lock()
	delete(v.secret, machine)
	v.mu.Unlock()
}

func (v *unlockVault) repin(machine, key string) {
	v.mu.Lock()
	delete(v.secret, machine)
	delete(v.boxes, machine)
	v.pins[machine] = key
	v.mu.Unlock()
	v.kept(machine, key)
	v.keptBox(machine, nil)
}

func (v *unlockVault) keptBox(machine string, b *rememberedBox) {
	if v.saveBox != nil {
		v.saveBox(machine, b)
	}
}

func (v *unlockVault) keepBox(machine string, b rememberedBox) {
	v.mu.Lock()
	v.boxes[machine] = b
	v.mu.Unlock()
	v.keptBox(machine, &b)
}

// boxFor answers the box kept under this code; one kept under another code is dropped.
func (v *unlockVault) boxFor(machine, code string) *rememberedBox {
	v.mu.Lock()
	b, ok := v.boxes[machine]
	other := ok && b.Code != code
	if other {
		delete(v.boxes, machine)
	}
	v.mu.Unlock()
	switch {
	case !ok:
		return nil
	case other:
		v.keptBox(machine, nil)
		return nil
	}
	return &b
}

func (v *unlockVault) dropBox(machine string) string {
	v.mu.Lock()
	b, ok := v.boxes[machine]
	delete(v.boxes, machine)
	v.mu.Unlock()
	if ok {
		v.keptBox(machine, nil)
	}
	return b.ID
}

// ---- unlock-flow.ts

type unlockDeps struct {
	door          unlockDoor
	vault         *unlockVault
	machine       string
	codeID        string // "" when no connect code's id is known
	plainRemember bool
	// paired: the door is inside the session the Mac's connect code seals. Only the Mac
	// that was paired can answer there, so the key it hands over needs no second check.
	paired bool
}

// trustOf is the vault's word on a key. A key first seen inside the paired session is
// pinned as it comes; one that differs from the pin is "changed" on every road.
func (d unlockDeps) trustOf(key string) string {
	trust := d.vault.trust(d.machine, key)
	if trust == "new" && d.paired {
		d.vault.pin(d.machine, key)
		return "same"
	}
	return trust
}

func (d unlockDeps) boxRoad() string {
	if d.door.SealedV2() && d.codeID != "" {
		return d.codeID
	}
	return ""
}

func (d unlockDeps) keptBox(remember int) *rememberedBox {
	code := d.boxRoad()
	if code == "" || remember != 1 {
		return nil
	}
	return d.vault.boxFor(d.machine, code)
}

func (d unlockDeps) keptPassword() (string, bool) {
	if !d.plainRemember {
		return "", false
	}
	return d.vault.recall(d.machine)
}

type unlockPrepared struct {
	Kind         string // ready done error
	Key          string
	Trust        string
	Saved        bool
	Rememberable bool
	Message      string
}

func prepareUnlock(ctx context.Context, d unlockDeps) (unlockPrepared, error) {
	opened, err := d.door.Begin(ctx)
	if err != nil {
		return unlockPrepared{}, err
	}
	if !opened.OK {
		if opened.Outcome == "not-locked" {
			return unlockPrepared{Kind: "done"}, nil
		}
		return unlockPrepared{Kind: "error", Message: opened.Error}, nil
	}
	trust := d.trustOf(opened.Key)
	_, hasPassword := d.keptPassword()
	saved := trust == "same" && (d.keptBox(opened.Remember) != nil || hasPassword)
	return unlockPrepared{Kind: "ready", Key: opened.Key, Trust: trust, Saved: saved, Rememberable: d.boxRoad() != "" && opened.Remember == 1}, nil
}

func padFor(password string) string {
	return strings.Repeat("0", max(0, unlockPasswordMax-u16len(password)))
}

type unlockResult struct {
	Kind    string // done changed error
	Key     string
	Message string
}

// runUnlock is unlock-flow.ts · runUnlock. password nil: the saved one.
func runUnlock(ctx context.Context, d unlockDeps, shownKey string, password *string, remember bool) (unlockResult, error) {
	opened, err := d.door.Begin(ctx)
	if err != nil {
		return unlockResult{}, err
	}
	if !opened.OK {
		if opened.Outcome == "not-locked" {
			return unlockResult{Kind: "done"}, nil
		}
		return unlockResult{Kind: "error", Message: opened.Error}, nil
	}
	trust := d.trustOf(opened.Key)
	if trust == "changed" || opened.Key != shownKey {
		return unlockResult{Kind: "changed", Key: opened.Key}, nil
	}
	saved := password == nil
	var box *rememberedBox
	if saved {
		box = d.keptBox(opened.Remember)
	}
	pw := password
	if pw == nil && box == nil {
		if p, ok := d.keptPassword(); ok {
			pw = &p
		}
	}
	if box == nil && (pw == nil || *pw == "") {
		return unlockResult{Kind: "error", Message: "Type this Mac’s password."}, nil
	}
	if pw != nil && u16len(*pw) > unlockPasswordMax {
		return unlockResult{Kind: "error", Message: "That password is too long to send."}, nil
	}
	asks := pw != nil && remember && d.boxRoad() != "" && opened.Remember == 1
	var message any
	if box != nil {
		message = map[string]any{"c": opened.Challenge, "b": box.Box}
	} else {
		m := map[string]any{"c": opened.Challenge, "p": *pw, "z": padFor(*pw)}
		if asks {
			m["m"] = 1
		}
		message = m
	}
	text, _ := json.Marshal(message)
	sealed, err := sealForMac(opened.Key, string(text), unlockInfo)
	if err != nil {
		return unlockResult{}, err
	}
	if trust == "new" {
		d.vault.pin(d.machine, opened.Key)
	}
	ans, err := d.door.Send(ctx, sealed)
	if err != nil {
		return unlockResult{}, err
	}
	if ans.OK {
		if asks && ans.Remembered != nil {
			d.keepBoxFor(ctx, opened.Key, *pw, *ans.Remembered)
		} else if remember && pw != nil && d.plainRemember {
			d.vault.remember(d.machine, *pw)
		}
		return unlockResult{Kind: "done"}, nil
	}
	if ans.Outcome == "not-locked" {
		return unlockResult{Kind: "done"}, nil
	}
	if box != nil && (ans.Outcome == "forgotten" || ans.Outcome == "wrong") {
		d.vault.dropBox(d.machine)
	} else if ans.Outcome == "wrong" && saved {
		d.vault.forgetPassword(d.machine)
	}
	return unlockResult{Kind: "error", Message: ans.Error}, nil
}

func (d unlockDeps) keepBoxFor(ctx context.Context, key, password, id string) {
	code := d.boxRoad()
	if code == "" {
		return
	}
	text, _ := json.Marshal(map[string]any{"p": password, "r": id, "z": padFor(password)})
	box, err := sealForMac(key, string(text), rememberInfo)
	if err != nil {
		d.door.Forget(ctx, id)
		return
	}
	d.vault.keepBox(d.machine, rememberedBox{Box: box, ID: id, Code: code})
}

// forgetRemembered answers whether the Mac heard it.
func forgetRemembered(ctx context.Context, d unlockDeps) bool {
	d.vault.forgetPassword(d.machine)
	id := d.vault.dropBox(d.machine)
	if id == "" {
		return true
	}
	ok, err := d.door.Forget(ctx, id)
	return err == nil && ok
}

// forgetNotTold is UnlockSheet.tsx · FORGET_NOT_TOLD.
const forgetNotTold = "This device forgot the password, but the Mac could not be told. It drops it when you rotate the pairing at the Mac, or forget this device there."

func afterForget(told bool) string {
	if told {
		return ""
	}
	return forgetNotTold
}

// rememberOffered is UnlockSheet.tsx · rememberOffered.
func rememberOffered(ownPage, rememberable bool) bool { return ownPage || rememberable }

// ---- unlock-grant-flow.ts

type grantSession struct {
	ID, MacKey, UnlockKey string
	Digest                []byte
	Private               *ecdh.PrivateKey
	Words                 []string
	Until                 float64
}

type grantAsked struct {
	OK        bool    `json:"ok"`
	Error     string  `json:"error"`
	ID        string  `json:"id"`
	MacKey    string  `json:"macKey"`
	MacNonce  string  `json:"macNonce"`
	UnlockKey string  `json:"unlockKey"`
	Until     float64 `json:"until"`
}

type grantStatus struct {
	OK     bool   `json:"ok"`
	Error  string `json:"error"`
	State  string `json:"state"`
	Sealed string `json:"sealed"`
	By     string `json:"by"`
}

type grantAPI interface {
	GrantAsk(ctx context.Context, commit string) (json.RawMessage, error)
	GrantReveal(ctx context.Context, id, key, nonce string) (json.RawMessage, error)
	GrantStatus(ctx context.Context, id string) (json.RawMessage, error)
}

// startGrant answers a session, or a refusal's words.
func startGrant(ctx context.Context, api grantAPI) (*grantSession, string, error) {
	priv, pub, err := mintGrantKey()
	if err != nil {
		return nil, "", err
	}
	nonce := grantNonce()
	raw, err := api.GrantAsk(ctx, commitmentOf(pub, nonce))
	if err != nil {
		return nil, "", err
	}
	var asked grantAsked
	if err := json.Unmarshal(raw, &asked); err != nil {
		return nil, "", err
	}
	if !asked.OK {
		return nil, asked.Error, nil
	}
	raw, err = api.GrantReveal(ctx, asked.ID, pub, nonce)
	if err != nil {
		return nil, "", err
	}
	var revealed grantAsked
	if err := json.Unmarshal(raw, &revealed); err != nil {
		return nil, "", err
	}
	if !revealed.OK {
		return nil, revealed.Error, nil
	}
	digest := grantDigest(grantRecord{ID: asked.ID, MacKey: asked.MacKey, MacNonce: asked.MacNonce, UnlockKey: asked.UnlockKey, PhoneKey: pub, PhoneNonce: nonce})
	return &grantSession{ID: asked.ID, MacKey: asked.MacKey, UnlockKey: asked.UnlockKey, Digest: digest, Private: priv, Words: wordsOfGrant(digest), Until: asked.Until}, "", nil
}

type grantPoll struct {
	Kind    string // waiting done denied error
	Code    string
	By      string
	Message string
}

// pollGrant is unlock-grant-flow.ts · pollGrant.
func pollGrant(ctx context.Context, api grantAPI, s *grantSession) (grantPoll, error) {
	raw, err := api.GrantStatus(ctx, s.ID)
	if err != nil {
		return grantPoll{}, err
	}
	var said grantStatus
	if err := json.Unmarshal(raw, &said); err != nil {
		return grantPoll{}, err
	}
	return grantPollOf(said, func(sealed string) string { return openGrantCode(s.Private, s.MacKey, s.Digest, sealed) }), nil
}

func grantPollOf(said grantStatus, open func(string) string) grantPoll {
	if !said.OK {
		return grantPoll{Kind: "error", Message: said.Error}
	}
	switch said.State {
	case "waiting":
		return grantPoll{Kind: "waiting"}
	case "denied":
		if said.By != "" {
			return grantPoll{Kind: "denied", Message: "Not allowed, by " + said.By + "."}
		}
		return grantPoll{Kind: "denied", Message: "Not allowed."}
	case "expired":
		return grantPoll{Kind: "denied", Message: "Nobody answered in time. Start again."}
	}
	code := ""
	if said.Sealed != "" {
		code = open(said.Sealed)
	}
	if !connectCodeShape.MatchString(code) {
		return grantPoll{Kind: "error", Message: "The answer did not open with this set-up’s key, so nothing was kept. Start again."}
	}
	return grantPoll{Kind: "done", Code: code, By: said.By}
}

// grantDoneWords is UnlockGrantSheet.tsx's done line.
func grantDoneWords(by string) string {
	if by != "" {
		return "This browser can now unlock this Mac with its password, allowed by " + by + "."
	}
	return "This browser can now unlock this Mac with its password."
}
