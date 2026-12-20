package app

import (
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// A screen card's bar, its refusals and its covers (UseOverlay, RemotePanel, RemoteBarView).
func TestUseCardBarAndControl(t *testing.T) {
	src := newDeskSource(t, true)
	src.status = map[string]any{"state": "live", "use": "computer", "input": true,
		"control": map[string]any{"switchOn": true, "until": nil, "heldBy": nil, "awake": false, "machine": "darwin"}}
	src.access = map[string]any{"state": nil, "control": nil}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.s.use.connectCode = "c" // a page paired with this Mac: it can ask for the password
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.openItem("rr-screen")
	r.poll("the card's status", func() bool { return r.s.cast != nil && r.s.cast.device != nil })
	r.poll("the bar", func() bool { return r.tt.HasText("Take control") && r.tt.HasText("Live") })

	// Refused for a reason with a next action: the panel stands over the picture, opaque.
	src.refusal = map[string]any{"id": "locked", "platform": "darwin", "build": map[string]any{"settingsName": "Cookrew", "restart": "self", "agents": "keep"},
		"then": nil, "detail": nil, "lastSeenAt": nil, "until": nil, "waiting": false}
	r.click("Take control")
	r.poll("the refusal", func() bool {
		return r.tt.HasText("This Mac is locked") && r.tt.HasText("Unlock it from here with its password, and the picture comes back by itself.")
	})
	if !src.saw("take rr-screen") {
		t.Fatalf("take was not asked: %v", src.calls)
	}
	r.click("Keep watching")
	r.poll("back to the picture", func() bool { return !r.tt.HasText("This Mac is locked") && r.tt.HasText("Take control") })

	// Allowed: the bar says who holds it, and Give back asks for it to be given.
	src.dmu.Lock()
	src.controlOK = true
	src.status["control"] = map[string]any{"switchOn": true, "until": nowMs() + 600_000, "heldBy": nil, "awake": true, "machine": "darwin"}
	src.dmu.Unlock()
	r.s.cast.take(withStatus(src.status), nil, 0, 0)
	r.poll("the hand", func() bool {
		return r.tt.HasText("Give back") && r.tt.HasText("You have control · 10 min left") && r.tt.HasText("Keeping the Mac awake while you watch")
	})
	r.click("Give back")
	r.poll("given back", func() bool { return src.saw("give rr-screen") })
}

// A screen nobody may drive still says so, and an offline one says why (deviceLine, the switch's hint).
func TestUseCardLines(t *testing.T) {
	src := newDeskSource(t, true)
	src.status = map[string]any{"state": "live", "use": "computer", "input": false,
		"control": map[string]any{"switchOn": false, "until": nil, "heldBy": "Ana’s iPhone", "awake": false, "machine": "linux"}}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.s.use.connectCode = "c" // a page paired with this Mac: it can ask for the password
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.openItem("rr-screen")
	r.poll("held", func() bool { return r.tt.HasText("Live · Ana’s iPhone has control") })
	r.s.cast.take(withStatus(map[string]any{"state": "offline", "use": "computer", "message": "Screen Recording is off", "input": false}), nil, 0, 0)
	r.poll("the line", func() bool { return r.tt.HasText("Screen Recording is off") })
}

// The picker, from the prompt's new-agent picker (WhoPicker · OPEN NOW, the
// Dock's acts.onSource): windows in tabs, a pick makes a card, no windows says so.
func TestUsePicker(t *testing.T) {
	src := newDeskSource(t, false)
	src.list = map[string]any{"state": "ready", "remote": nil, "windowsNote": nil,
		"screens": []any{map[string]any{"id": "screen:main", "kind": "screen", "title": "Built-in Retina Display", "app": nil, "thumb": nil, "icon": nil, "width": 1512.0, "height": 982.0}},
		"windows": []any{map[string]any{"id": "window:1", "kind": "window", "title": "cookrew — main.go", "app": "Visual Studio Code", "thumb": nil, "icon": nil, "width": 1200.0, "height": 800.0}}}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	// The way a person gets here: the prompt's chip opens the picker, OPEN NOW · Window or screen.
	r.s.pr.open = true
	r.poll("the chip", func() bool { return r.tt.HasText("Claude Code ▾") })
	r.click("New Claude Code agent · choose what it runs")
	r.poll("open now", func() bool { return r.tt.HasText("OPEN NOW") && r.tt.HasText("Window or screen") })
	r.click("Window or screen")
	if r.s.pr.who {
		t.Fatal("the picker stayed open")
	}
	r.poll("the sheet", func() bool {
		return r.tt.HasText("Share a window or screen") && r.tt.HasText("Windows") && r.tt.HasText("Entire screen")
	})
	r.poll("the window", func() bool {
		return r.tt.HasText("cookrew — main.go") && r.tt.HasText("Visual Studio Code") && r.tt.HasText("C")
	})
	r.click("Entire screen")
	r.poll("the displays", func() bool { return r.tt.HasText("Built-in Retina Display") })
	r.click("Windows")
	r.poll("loading", func() bool { return r.s.use.picker != nil && r.s.use.picker.load.List != nil })
	src.dmu.Lock()
	src.list["windows"] = []any{}
	src.list["screens"] = []any{}
	src.dmu.Unlock()
	r.s.readSources(r.s.use.picker)
	r.poll("nothing open", func() bool { return r.tt.HasText("No windows are open on this screen") })
	src.dmu.Lock()
	src.list["windows"] = []any{map[string]any{"id": "window:1", "kind": "window", "title": "cookrew — main.go", "app": "Visual Studio Code", "thumb": nil, "icon": nil, "width": 1200.0, "height": 800.0}}
	src.dmu.Unlock()
	r.s.readSources(r.s.use.picker)
	r.poll("the window again", func() bool { return r.tt.HasText("cookrew — main.go") })
	r.click("cookrew — main.go")
	r.poll("the pick", func() bool { return src.saw(`open {"source":"window:1"}`) && r.s.use.picker == nil })
}

// A remote desktop picker whose Mac is locked: unlock is offered by itself, and the sheet says why.
func TestUsePickerAutoUnlock(t *testing.T) {
	src := newDeskSource(t, true)
	src.list = map[string]any{"state": "unavailable", "windows": []any{}, "screens": []any{}, "windowsNote": nil,
		"remote": map[string]any{"id": "locked", "platform": "darwin", "build": map[string]any{"settingsName": "Cookrew", "restart": "self", "agents": "keep"},
			"then": nil, "detail": nil, "lastSeenAt": nil, "until": nil, "waiting": false}}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	// The view's toolbar, top right (ViewTools.tsx · RemoteDeskButton).
	r.click("Remote desktop")
	if p := r.s.use.picker; p == nil || !p.remoteDesktop || p.tab != "screens" {
		t.Fatalf("picker %+v", p)
	}
	r.poll("the sheet and its state", func() bool { return r.tt.HasText("Remote desktop") && r.tt.HasText("This Mac is locked") })
	// Away with no connect code: no door of its own, and the sheet says so plainly.
	if !src.saw("sources") {
		t.Fatalf("no sources read: %v", src.calls)
	}
	// No connect code away from the Mac: the locked state offers the set-up instead of a password.
	r.poll("the set-up", func() bool {
		return r.tt.HasText("This browser is not set up to unlock it yet. Set it up from here: a device that can already unlock this Mac approves it, or someone at the Mac does.")
	})
}

// Unlock from the Mac's own page: the key's words once, a wrong password, then the right one.
func TestUseUnlockSheet(t *testing.T) {
	src := newDeskSource(t, false)
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	done := 0
	r.s.openUnlockSheet(func() { done++ })
	r.poll("the words", func() bool {
		return r.tt.HasText("First time from this device. When you are next at the Mac, check these words match its ⋯ menu:")
	})
	words, _ := wordsOfKey(spkiOf(src.macKey.PublicKey()))
	if !r.tt.HasText(strings.Join(words, " ")) {
		t.Fatalf("no words %q in %q", strings.Join(words, " "), r.tt.Texts())
	}
	if _, ok := r.tt.Find("Mac password"); !ok {
		t.Fatalf("no password field: %q", r.tt.Texts())
	}
	r.tt.Type("wrong 中 😀")
	r.click("Unlock")
	r.poll("the refusal", func() bool { return src.saw("unlock") && r.tt.HasText("Wrong password.") })
	r.click("Mac password") // the sheet re-prepared: the field is new, and empty
	r.tt.Type(src.password) // the field is cleared after a failed try
	r.click("Unlock")
	r.poll("unlocked", func() bool { return done == 1 && r.s.use.unlock == nil })
	src.dmu.Lock()
	sent := src.sent
	src.dmu.Unlock()
	if len(sent) != 2 || sent[0]["p"] != "wrong 中 😀" || sent[1]["p"] != src.password {
		t.Fatalf("sent %v", sent)
	}
	if sent[1]["z"] != strings.Repeat("0", 128-u16len(src.password)) {
		t.Fatalf("padding %v", sent[1]["z"])
	}
}

// A Mac whose key changed sends nothing until the reader says the words match.
func TestUseUnlockKeyChanged(t *testing.T) {
	src := newDeskSource(t, false)
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.openUnlockSheet(nil)
	r.poll("the words", func() bool { return r.s.use.unlock != nil && r.s.use.unlock.shown != nil })
	r.tt.Type("hunter3")
	// Another key answers now: what the reader saw is not what is on offer.
	src.dmu.Lock()
	src.rotateAt, src.opens = 1, 0
	src.dmu.Unlock()
	r.click("Unlock")
	r.poll("changed", func() bool {
		return r.tt.HasText("This Mac’s key changed") && r.tt.HasText("Nothing was sent. Only continue if these words match the ⋯ menu on the Mac itself:")
	})
	src.dmu.Lock()
	sent := len(src.sent)
	src.dmu.Unlock()
	if sent != 0 {
		t.Fatalf("%d passwords were sent", sent)
	}
	r.click("They match")
	r.poll("trusted", func() bool { return r.s.use.unlock.shown.trust == "same" })
}

// Set up unlock with no QR: the words are compared, the Mac's answer opens, the code and key are kept.
func TestUseGrantSheet(t *testing.T) {
	src := newDeskSource(t, true)
	grantPollEvery = 15 * time.Millisecond
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	done := 0
	r.s.openGrantSheet(func() { done++ })
	r.poll("waiting", func() bool {
		return r.tt.HasText("Asking this Mac…") || r.tt.HasText("Approve this browser on the Mac, or on a device that can already unlock it. Approve only if it shows these words:")
	})
	words := src.grantWords()
	r.poll("the words", func() bool { return r.tt.HasText(strings.Join(words, " ")) })
	src.dmu.Lock()
	src.allowed = true
	src.dmu.Unlock()
	r.poll("done", func() bool {
		return r.tt.HasText("This browser can now unlock this Mac with its password, allowed by Ana’s iPhone.")
	})
	r.click("Done")
	r.poll("closed", func() bool { return done == 1 && r.s.use.grant == nil })
	if r.s.use.connectCode != src.code {
		t.Fatalf("kept code %q", r.s.use.connectCode)
	}
	if r.s.useVault().trust("", spkiOf(src.macKey.PublicKey())) != "same" {
		t.Fatal("the Mac's key was not pinned from the set-up")
	}
}

// Another device asks, and this one approves or puts it off.
func TestUseGrantPrompt(t *testing.T) {
	src := newDeskSource(t, true)
	src.pending = []grantPending{{ID: "g7", Name: "Ana’s iPhone", Words: []string{"abandon", "ability", "able", "about"}, AskedAt: 1, Until: nowMs() + 60_000}}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.s.use.connectCode = "c" // reach ready: an approval needs a trusted way
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.setGrantsWaiting(1)
	r.poll("the ask", func() bool {
		return r.tt.HasText("Let Ana’s iPhone unlock this Mac?") && r.tt.HasText("abandon ability able about")
	})
	r.click("Later")
	r.poll("put away", func() bool { return !r.tt.HasText("Let Ana’s iPhone unlock this Mac?") })
	src.dmu.Lock()
	src.pending = []grantPending{{ID: "g8", Name: "Sam’s iPad", Words: []string{"candy", "proud", "tide", "segment"}, AskedAt: 2, Until: nowMs() + 60_000}}
	src.dmu.Unlock()
	r.s.setGrantsWaiting(1)
	r.poll("the ask again", func() bool { return r.tt.HasText("Let Sam’s iPad unlock this Mac?") })
	r.click("Don’t allow")
	r.poll("decided", func() bool {
		src.dmu.Lock()
		defer src.dmu.Unlock()
		return len(src.decided) == 1 && src.decided[0] == "deny g8"
	})
}

// While someone is on this machine, its own window says so, with Stop.
func TestUseHostBanner(t *testing.T) {
	src := newDeskSource(t, false)
	src.host = map[string]any{"rows": []any{
		map[string]any{"key": "d1", "who": "Ana’s iPhone", "card": "b1", "cardName": "cookrew — main.go", "mode": "watching", "since": 1.0},
		map[string]any{"key": "d2", "who": "Sam’s iPad", "card": "b2", "cardName": "Safari", "mode": "controlling", "since": 2.0}}, "awake": true}
	r, cancel := runDesk(t, src)
	defer cancel()
	// The banner is on the host, in its own words (hostPlatformOf): this Mac, this PC.
	awake := map[string]string{
		"darwin":  "Keeping this Mac awake while it is watched",
		"windows": "Keeping this PC awake while it is watched",
	}[runtime.GOOS]
	if awake == "" {
		awake = "Keeping this machine awake while it is watched"
	}
	r.poll("the banner", func() bool {
		return r.tt.HasText("Sam’s iPad is controlling Safari, and 1 more") && r.tt.HasText(awake)
	})
	r.click("Stop")
	r.poll("stopped", func() bool { return src.saw("stop") })
}

// The ⋯ menu's switch is the machine's own, and flipping it asks the Mac.
func TestUseSwitchRow(t *testing.T) {
	src := newDeskSource(t, false)
	ready := map[string]any{"id": "ready", "platform": "darwin", "build": map[string]any{"settingsName": "Cookrew", "restart": "self", "agents": "keep"},
		"then": nil, "detail": nil, "lastSeenAt": nil, "until": nil, "waiting": false}
	src.access = map[string]any{"state": ready, "control": map[string]any{"available": true, "switchOn": false, "accessibility": true}}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.click("More") // the header's ⋯: opening it reads remoteAccess
	r.poll("the row", func() bool { return r.tt.HasText("Allow remote control of this Mac") })
	r.click("Allow remote control of this Mac")
	r.poll("on", func() bool {
		src.dmu.Lock()
		defer src.dmu.Unlock()
		return len(src.switched) == 1 && src.switched[0] && r.tt.HasText("Remote control: on")
	})
}

// A window that closed offers the whole screen, or another window, on the same card.
func TestUseGoneWindow(t *testing.T) {
	src := newDeskSource(t, true)
	src.status = map[string]any{"state": "offline", "use": "computer", "input": false, "gone": "window", "message": "gone"}
	src.list = map[string]any{"state": "ready", "remote": nil, "windowsNote": nil, "windows": []any{map[string]any{"id": "window:2", "kind": "window", "title": "Mail", "app": nil, "thumb": nil, "icon": nil, "width": 800.0, "height": 600.0}}, "screens": []any{}}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.s.use.connectCode = "c" // a page paired with this Mac: it can ask for the password
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.openItem("rr-screen")
	r.poll("the offer", func() bool { return r.tt.HasText("Show the screen") && r.tt.HasText("Pick another window") })
	r.click("Show the screen")
	r.poll("the screen", func() bool { return src.saw(`open {"card":"rr-screen","source":"screen:main"}`) })
}

// withStatus is a card's status as the cast sends it (browser-stream.ts · t:"status").
func withStatus(st map[string]any) map[string]any {
	m := map[string]any{"t": "status"}
	for k, v := range st {
		m[k] = v
	}
	return m
}

// A card whose state cannot be read is covered; Check again's answer stands until the card's state changes.
func TestUseCoverCheckAgain(t *testing.T) {
	src := newDeskSource(t, false)
	locked := map[string]any{"id": "locked", "platform": "darwin", "build": map[string]any{"settingsName": "Cookrew", "restart": "self", "agents": "keep"},
		"then": nil, "detail": nil, "lastSeenAt": nil, "until": nil, "waiting": false}
	src.status = map[string]any{"state": "live", "use": "computer", "input": false, "remote": locked, "control": map[string]any{"switchOn": true, "machine": "darwin"}}
	src.access = map[string]any{"state": map[string]any{"id": "ready", "platform": "darwin", "build": map[string]any{"settingsName": "Cookrew", "restart": "self", "agents": "keep"}}, "control": nil}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	r.s.openItem("rr-screen")
	r.poll("the cover", func() bool { return r.tt.HasText("This Mac is locked") && !r.tt.HasText("Take control") })
	r.click("Check again")
	r.poll("the answer", func() bool { return r.tt.HasText("Ready") && r.tt.HasText("The screen of this Mac can be shared.") })
	r.settle(150) // and it must not be thrown away by the next frame
	if !r.tt.HasText("Ready") {
		t.Fatalf("Check again's answer went away: %q", r.tt.Texts())
	}
	if !src.saw("access") {
		t.Fatalf("no access read: %v", src.calls)
	}
}

// Set up once is set up for good: the code and the Mac's key outlast the app, and the
// next start offers Unlock (over the relay, which seals with that code), not Set up unlock.
func TestUseUnlockKeptPastARestart(t *testing.T) {
	src := newDeskSource(t, true)
	grantPollEvery = 15 * time.Millisecond
	kept := &console.MemKV{}
	r, cancel := runDesk(t, src)
	defer cancel()
	r.s.Kept, r.s.MachineID = kept, "mac-1"
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	if r.s.useReach() != "unpaired" {
		t.Fatal("a device holding nothing reads as set up")
	}
	r.s.openGrantSheet(nil)
	r.poll("waiting", func() bool { return r.s.use.grant != nil && r.s.use.grant.phase.Kind == "waiting" })
	src.dmu.Lock()
	src.allowed = true
	src.dmu.Unlock()
	r.poll("done", func() bool { return r.s.use.grant.phase.Kind == "done" })
	if code, _ := kept.Get(console.CodeKey("mac-1")); code != src.code {
		t.Fatalf("kept code %q", code)
	}
	key := spkiOf(src.macKey.PublicKey())
	if pin, _ := kept.Get(unlockPinKey("mac-1")); pin != key {
		t.Fatalf("kept pin %q", pin)
	}

	// The app starts again: nothing in memory, the same lasting storage.
	next := &Store{Kept: kept, MachineID: "mac-1", src: src}
	if next.useReach() != "ready" {
		t.Fatal("set up again after a restart")
	}
	if next.useVault().trust("", key) != "same" {
		t.Fatal("the Mac's key was not kept")
	}

	// And Unlock goes to the Mac's door with the key already trusted.
	r.click("Done")
	r.s.use = useDesk{}
	done := 0
	r.s.openUnlockSheet(func() { done++ })
	r.poll("ready", func() bool { return r.s.use.unlock != nil && r.s.use.unlock.shown != nil })
	if r.s.use.unlock.shown.trust != "same" || r.s.use.unlock.ownPage {
		t.Fatalf("shown %+v ownPage %v", r.s.use.unlock.shown, r.s.use.unlock.ownPage)
	}
	r.click("Mac password")
	r.tt.Type(src.password)
	r.click("Unlock")
	r.poll("unlocked", func() bool { return done == 1 && src.saw("unlock") })
}

// A phone that reaches the Mac with a connect code from its pairing is set up already.
func TestUseReachReadsTheRelaysCode(t *testing.T) {
	src := newDeskSource(t, true)
	kept := &console.MemKV{}
	s := &Store{Kept: kept, MachineID: "Mac-1", src: src}
	if s.useReach() != "unpaired" {
		t.Fatal("nothing held, yet set up")
	}
	kept.Set(console.CodeKey("mac-1"), strings.Repeat("A", 43))
	if s.useReach() != "ready" {
		t.Fatal("the relay's code was not read")
	}
}
