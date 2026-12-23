package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// What this device keeps to reach a locked Mac, past a restart: the Mac's
// connect code (where the relay keeps it, so the relay seals with it too) and
// the Mac's unlock key as it was checked (its pin). Without them the phone
// asked to set up unlock again every time it started.
//
// A remembered password is a box: sealed to the Mac's unlock key, so this
// device cannot open it, with an id the Mac issued to this device and takes
// back on its own (unlock-remembered.ts). The password itself is never kept
// here. The box is held in memory for as long as the app runs (RunKept) and
// never written to lasting storage: whoever copied that storage would hold,
// beside the machine's key and connect code, the one thing they lack to open
// a locked Mac. The React console kept it under a key the browser would not
// give out; nothing here has such a key on every platform.

// unlockPinKey is where the Mac's checked unlock key is kept, beside its connect code.
func unlockPinKey(machine string) string { return console.CodeKey(machine) + ":unlock" }

// unlockBoxKey is where a remembered password's box is held for this run (RunKept).
func unlockBoxKey(machine string) string { return console.CodeKey(machine) + ":unlock-box" }

// codeLabel names a connect code without holding it: a box is used only under the code it was kept under.
func codeLabel(code string) string {
	if code == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("unlock-box/1:" + code))
	return hex.EncodeToString(sum[:8])
}

// heldCode is the connect code this device holds for the machine in scope, or "".
func (s *Store) heldCode() string {
	if s.use.connectCode != "" {
		return s.use.connectCode
	}
	if s.Kept == nil || s.MachineID == "" {
		return ""
	}
	if code, ok := s.Kept.Get(console.CodeKey(s.MachineID)); ok && connectCodeShape.MatchString(code) {
		return code
	}
	return ""
}

// pairedCode is the connect code every request to this Mac is sealed with, or "". It is
// the code the relay keeps, and only once the relay has sealed a session with it: from
// then on it sends this Mac nothing outside one (console.Relay · sealed), so what the
// Mac's door answers came from the Mac that was paired, and from nobody on the way.
func (s *Store) pairedCode() string {
	if s.Kept == nil || s.MachineID == "" {
		return ""
	}
	code, ok := s.Kept.Get(console.CodeKey(s.MachineID))
	if !ok || !connectCodeShape.MatchString(code) {
		return ""
	}
	if pinned, ok := s.Kept.Get(console.SealPinKey(s.MachineID)); !ok || pinned == "" {
		return ""
	}
	return code
}

// keepCode holds a connect code set up from here. A code the relay already keeps is left
// as it is: it is the one this device reaches the Mac with now.
func (s *Store) keepCode(code string) {
	s.use.connectCode = code
	if s.Kept == nil || s.MachineID == "" {
		return
	}
	if held, ok := s.Kept.Get(console.CodeKey(s.MachineID)); ok && connectCodeShape.MatchString(held) {
		return
	}
	s.Kept.Set(console.CodeKey(s.MachineID), code)
}

// runKept is the console app's memory for this run: one for every machine it enters.
func (a *ConsoleApp) runKept() keptKV {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.run == nil {
		a.run = &console.MemKV{}
	}
	return a.run
}

// keptVault is a vault whose pin lasts in Kept and whose remembered box lasts this run (RunKept);
// plain memory where nothing is kept.
func (s *Store) keptVault() *unlockVault {
	v := newUnlockVault()
	if s.Kept == nil || s.MachineID == "" {
		return v
	}
	kept, key := s.Kept, unlockPinKey(s.MachineID)
	if pin, ok := kept.Get(key); ok && pin != "" {
		v.pins[""] = pin
	}
	v.save = func(machine, pin string) {
		if machine == "" {
			kept.Set(key, pin)
		}
	}
	boxKey := unlockBoxKey(s.MachineID)
	// 0.8.271 wrote the box to lasting storage: wiped where it is found, and never read.
	if left, ok := kept.Get(boxKey); ok && left != "" {
		kept.Set(boxKey, "")
	}
	run := s.RunKept
	if run == nil {
		return v
	}
	if raw, ok := run.Get(boxKey); ok && raw != "" {
		var b rememberedBox
		if json.Unmarshal([]byte(raw), &b) == nil && b.Box != "" && b.ID != "" && b.Code != "" {
			v.boxes[""] = b
		}
	}
	v.saveBox = func(machine string, b *rememberedBox) {
		if machine != "" {
			return
		}
		text := ""
		if b != nil {
			raw, _ := json.Marshal(b)
			text = string(raw)
		}
		run.Set(boxKey, text)
	}
	return v
}
