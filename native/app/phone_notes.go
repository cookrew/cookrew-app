package app

import (
	"strconv"
	"time"
)

// THE PHONE APP'S OWN NOTIFICATIONS (owner 12-20: the native app said "This browser cannot show
// Cookrew's notifications"). A browser's push needs a service worker; the app has none, so it tells
// the phone itself, from what the capsule's agents list already reads: an agent that needs you, a
// reply not yet read. The words are the desk's (notifier.ts · titleOf). Shown only while the app is
// out of sight; taken down when it comes back to the front, or when the agent no longer wants you.

// PhoneNotes is a phone's notification centre (console_mobile.go hands MyGo's in); nil elsewhere.
type PhoneNotes interface {
	// Show posts one, replacing a standing one of the same id; the first asks the phone's leave.
	Show(id, title, body string) error
	Close(id string)
	// InFront is whether the app is the one on the screen.
	InFront() bool
}

const (
	phoneNotesKept  = "cr_phone_notes"
	phoneNotesOnID  = "cookrew-notes-on"
	phoneNotesEvery = 700 * time.Millisecond
	// phoneClickWait is how long a tapped notification waits for its agent to be read (a cold launch).
	phoneClickWait = 30 * time.Second
)

// phoneNote is one agent that wants the owner, as a notification says it.
type phoneNote struct {
	ID    string // "agent:<id>", another machine's "agent:<machine>/<id>"
	Stamp string // its phase and since: a new one is news again
	Title string
	Body  string
	face  p6Face
}

// phoneNotesState is what the app has told and still shows.
type phoneNotesState struct {
	store  *Store            // the machine store the book is of
	told   map[string]string // id → stamp, every agent that wanted you at the last look
	shown  map[string]bool   // ids standing in the phone's notification centre
	queued bool
	click  string    // a tapped notification's id, until its agent is read
	clickT time.Time // when it was tapped
}

func phoneSince(f *float64) string {
	if f == nil {
		return ""
	}
	return strconv.FormatFloat(*f, 'f', -1, 64)
}

// phoneNotesOf is the capsule's agents as notifications (notifier.ts · titleOf and its body).
func phoneNotesOf(faces []p6Face) []phoneNote {
	out := make([]phoneNote, 0, len(faces))
	for _, f := range faces {
		if e := f.remote; e != nil {
			title := e.Name + " replied"
			if e.Why == "waiting" {
				title = e.Name + " needs you"
			}
			out = append(out, phoneNote{
				ID: "agent:" + e.MachineID + "/" + e.AgentID, Stamp: e.Why + "@" + phoneSince(e.Since),
				Title: title, Body: "in " + e.WorkspaceName + " on " + e.MachineName, face: f,
			})
			continue
		}
		title := f.a.Name + " replied"
		if f.a.Phase == "waiting" {
			title = f.a.Name + " needs you"
		}
		body := ""
		if f.where != "" {
			body = "in " + f.where
		}
		out = append(out, phoneNote{ID: "agent:" + f.a.ID, Stamp: f.a.Phase + "@" + phoneSince(f.a.PhaseSince), Title: title, Body: body, face: f})
	}
	return out
}

// phoneNotesStep is one look: what to show (new, or news again) and what to take down. The first
// look of a book tells nothing (what already waited is in the capsule); in front, nothing is shown
// and every standing one comes down.
func phoneNotesStep(told map[string]string, shown map[string]bool, now []phoneNote, first, inFront bool) (show []phoneNote, close []string, nextTold map[string]string) {
	nextTold = make(map[string]string, len(now))
	for _, n := range now {
		nextTold[n.ID] = n.Stamp
		if first || inFront {
			continue
		}
		if was, ok := told[n.ID]; !ok || was != n.Stamp {
			show = append(show, n)
		}
	}
	for id := range shown {
		if _, still := nextTold[id]; inFront || !still {
			close = append(close, id)
		}
	}
	return show, close, nextTold
}

func (a *ConsoleApp) phoneNotesOn() bool {
	if a.PhoneNotes == nil || a.C == nil || a.C.Kept == nil {
		return false
	}
	v, ok := a.C.Kept.Get(phoneNotesKept)
	return ok && v == "on"
}

// phoneNotesUpdater is a machine store's updater that looks again after its changes (at most so often).
func (a *ConsoleApp) phoneNotesUpdater(st *Store) Updater {
	if a.PhoneNotes == nil {
		return a.update
	}
	return func(fn func()) {
		a.update(func() {
			fn()
			a.phoneNotesSoon(st)
		})
	}
}

func (a *ConsoleApp) phoneNotesSoon(st *Store) {
	if a.notes.queued || (!a.phoneNotesOn() && a.notes.click == "") {
		return
	}
	a.notes.queued = true
	time.AfterFunc(phoneNotesEvery, func() {
		a.update(func() {
			a.notes.queued = false
			if a.machine == st {
				a.phoneNotesLook(st)
			}
		})
	})
}

// phoneNotesLook compares the capsule's agents with the last look, on the UI thread.
func (a *ConsoleApp) phoneNotesLook(st *Store) {
	p := &a.notes
	now := phoneNotesOf(st.dockPending().faces)
	a.phoneNotesTap(st, now)
	if !a.phoneNotesOn() {
		return
	}
	first := p.store != st
	if first {
		p.store, p.told = st, nil
	}
	if p.shown == nil {
		p.shown = map[string]bool{}
	}
	show, closing, told := phoneNotesStep(p.told, p.shown, now, first, a.PhoneNotes.InFront())
	p.told = told
	if a.liveTells() {
		show = nil // the machine's own line tells of it (phone_live.go)
	}
	for _, id := range closing {
		a.PhoneNotes.Close(id)
		delete(p.shown, id)
	}
	for _, n := range show {
		p.shown[n.ID] = true
		n := n
		go func() { _ = a.PhoneNotes.Show(n.ID, n.Title, n.Body) }()
	}
}

// PhoneNoteClicked is a tap on one of the app's notifications: its agent opens, once it is read.
func (a *ConsoleApp) PhoneNoteClicked(id string) {
	if a.update == nil {
		a.notes.click, a.notes.clickT = id, time.Now()
		return
	}
	a.update(func() {
		a.notes.click, a.notes.clickT = id, time.Now()
		a.phoneNotesTapLine()
		if a.machine != nil {
			a.phoneNotesLook(a.machine)
		}
	})
}

// phoneNotesTapLine is a tap on a line's notification: it says where it goes by itself.
func (a *ConsoleApp) phoneNotesTapLine() {
	if route, ok := liveNoteRoute(a.notes.click); ok {
		a.notes.click = ""
		a.liveFront() // the tap brings the app up: what it opens is not to wait
		a.land(route)
	}
}

func (a *ConsoleApp) phoneNotesTap(st *Store, now []phoneNote) {
	p := &a.notes
	if p.click == "" {
		return
	}
	if time.Since(p.clickT) > phoneClickWait {
		p.click = ""
		return
	}
	for _, n := range now {
		if n.ID != p.click {
			continue
		}
		p.click = ""
		if n.face.remote != nil {
			st.m17TapRemoteAgent(n.face)
		} else {
			st.dockEnterAgent(n.face)
		}
		return
	}
}

// phoneNotesPress is the menu's button on the phone: on asks the phone's leave with a first
// notification that says so; off takes every standing one down.
func (a *ConsoleApp) phoneNotesPress(action string) {
	if action != "on" {
		_ = a.C.Kept.Set(phoneNotesKept, "off")
		for id := range a.notes.shown {
			a.PhoneNotes.Close(id)
		}
		a.notes.shown, a.notes.store = nil, nil
		a.liveStop()
		a.push.status, a.push.line = "off", ""
		return
	}
	a.push.status = "busy"
	go func() {
		err := a.PhoneNotes.Show(phoneNotesOnID, "Notifications are on", "This phone is told when an agent needs you or replies.")
		a.update(func() {
			if err != nil {
				if a.live.asked { // asked by the app itself, and the person said no: not asked again
					_ = a.C.Kept.Set(phoneNotesKept, "off")
				}
				a.push.status, a.push.line = "off", "Allow Cookrew’s notifications in the phone’s Settings, then turn them on here."
				return
			}
			_ = a.C.Kept.Set(phoneNotesKept, "on")
			a.push.status, a.push.line = "on", a.phoneNotesLine()
			a.liveStart()
			if a.PhoneLive != nil {
				go func() { _ = a.PhoneLive.AskUnrestricted(a.ctx) }()
			}
			// What already waits is in the capsule: the book starts now.
			a.notes.store = nil
			if a.machine != nil {
				a.phoneNotesLook(a.machine)
			}
		})
		time.AfterFunc(6*time.Second, func() { a.PhoneNotes.Close(phoneNotesOnID) })
	}()
}

const phoneNotesOnLine = "This phone is told when an agent needs you or replies, while Cookrew is out of sight."

// phoneNotesLine says when this phone is told.
func (a *ConsoleApp) phoneNotesLine() string {
	if a.PhoneLive != nil {
		return phoneLiveOnLine
	}
	return phoneNotesOnLine
}

// phoneNotesStatus is the menu's state on the phone: the app's own switch, no registry.
func (a *ConsoleApp) phoneNotesStatus() {
	if a.phoneNotesOn() {
		a.push.status, a.push.line = "on", a.phoneNotesLine()
		return
	}
	a.push.status, a.push.line = "off", ""
}
