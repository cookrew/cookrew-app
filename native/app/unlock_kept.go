package app

import "github.com/cookrew/cookrew-app/native/core/console"

// What this device keeps to reach a locked Mac, past a restart: the Mac's
// connect code (where the relay keeps it, so the relay seals with it too) and
// the Mac's unlock key as it was checked (its pin). Without them the phone
// asked to set up unlock again every time it started.

// unlockPinKey is where the Mac's checked unlock key is kept, beside its connect code.
func unlockPinKey(machine string) string { return console.CodeKey(machine) + ":unlock" }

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

// keptVault is a vault whose pin lasts in Kept; plain memory where nothing is kept.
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
	return v
}
