package app

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/noteline"
)

// THE PHONE APP LIVES OUT OF SIGHT, AS AN IM DOES (owner 2026-12-23). On Android a service keeps the
// app running once notifications are on, over a restart of the phone and an update of the app. Out
// of sight it holds one quiet line to each of the account's machines (core/noteline): a reply or a
// question is in the phone's notifications as it happens (in the app too: owner 2026-12-24), one read elsewhere leaves them, and the
// canvas catches up behind it, so what is tapped is already there. All else it asks of a machine
// waits for the app to be looked at (console · Relay.Rest). Its own updates go in then too
// (phone_update.go). An iPhone suspends an app out of sight and has none of this; there, and with a
// machine of an older Cookrew, phone_notes.go tells what it can while the app runs.

// PhoneLive is the phone's side (native/phonelive, handed in by console_mobile.go); nil elsewhere.
type PhoneLive interface {
	// Showing is whether the app is on the screen now: a service starts it with nothing shown.
	Showing(ctx context.Context) bool
	// Start keeps the app running out of sight; Stop lets it go.
	Start(ctx context.Context) error
	Stop(ctx context.Context) error
	// Post shows a note, in place of a standing one of its key. Again puts one back without a sound.
	Post(ctx context.Context, n LiveNote, again bool) error
	Take(ctx context.Context, keys []string) error
	TakeAll(ctx context.Context) error
	// AskUnrestricted has the system ask the person, unless they already allowed it, to let the app
	// run without its battery limits.
	AskUnrestricted(ctx context.Context) error
	Metered() bool
	// OnBeat calls fn as the phone wakes the app: its alarm, or with anew a changed network.
	OnBeat(fn func(anew bool))
}

// LiveNote is one notification.
type LiveNote struct {
	Key   string `json:"key"` // its machine and tag: what stands in its place, and takes it down
	ID    string `json:"id"`  // what a tap says (liveNoteRoute)
	Title string `json:"title"`
	Text  string `json:"text"`
	Place string `json:"place"`
	// Artifact: an agent made or changed it; else an agent's own.
	Artifact bool  `json:"artifact"`
	At       int64 `json:"at"`
}

const (
	liveBookKey = "cr_phone_line:" // + the machine: what this phone has told of it (noteline.Book)
	liveNoteTag = "line:"
	// liveRestAfter: a glance at another app is no leaving.
	liveRestAfter = 30 * time.Second
	// liveCatchFor is how long the canvas catches up once a note came, and liveCatchEvery the least
	// between two: a snapshot is some hundred kilobytes, more careful where they are paid for.
	liveCatchFor     = 20 * time.Second
	liveCatchEvery   = time.Minute
	liveCatchMetered = 15 * time.Minute
	liveMachinesMax  = 8
	// liveArrival is how long after the app comes up a line opening tells nothing.
	liveArrival     = 15 * time.Second
	phoneLiveOnLine = "This phone is told at once when an agent needs you or replies, and of each new artifact, with Cookrew closed too."
)

type machineLine struct {
	line   *noteline.Line
	stop   context.CancelFunc
	book   noteline.Book
	served bool
}

// phoneLiveState is on the UI thread.
type phoneLiveState struct {
	on     bool
	lines  map[string]*machineLine
	away   bool      // out of sight
	awayAt time.Time // since when, on the wall's clock
	// frontAt is when it last came back; the app's start until then.
	frontAt time.Time
	turn    int       // one more each time it leaves or comes back: an older wait's end is nothing
	caught  time.Time // the canvas's last catching up
	asked   bool      // the first asking was made in this run
}

func liveWall() time.Time { return time.Now().Round(0) }

// followPhoneLive starts it where notifications are on. Off the UI thread.
func (a *ConsoleApp) followPhoneLive(ctx context.Context) {
	if a.PhoneLive == nil {
		return
	}
	a.update(func() { a.live.frontAt = liveWall() })
	a.PhoneLive.OnBeat(func(anew bool) { a.update(func() { a.liveBeat(anew) }) })
	showing := a.PhoneLive.Showing(ctx)
	a.update(func() {
		if !showing {
			a.liveAway()
		}
		if a.phoneNotesOn() {
			a.liveStart()
		}
	})
}

// liveStart keeps the app running and its lines open.
func (a *ConsoleApp) liveStart() {
	if a.PhoneLive == nil {
		return
	}
	a.live.on = true
	go func() {
		if err := a.PhoneLive.Start(a.ctx); err != nil {
			log.Printf("[cookrew] the phone will not keep the app running: %v", err)
		}
	}()
	a.liveSync()
}

func (a *ConsoleApp) liveStop() {
	if a.PhoneLive == nil {
		return
	}
	a.live.on = false
	for id, l := range a.live.lines {
		l.stop()
		delete(a.live.lines, id)
	}
	a.C.Relay.Rest(false)
	go func() {
		_ = a.PhoneLive.TakeAll(a.ctx)
		if err := a.PhoneLive.Stop(a.ctx); err != nil {
			log.Printf("[cookrew] the phone's service did not stop: %v", err)
		}
	}()
}

// liveMachines are the machines this phone holds a key of: the one in scope, then the others.
func (a *ConsoleApp) liveMachines() []string {
	var out []string
	last, _ := a.C.Kept.Get(phoneLastMachineKey)
	for _, first := range []bool{true, false} {
		for _, key := range a.C.Kept.Keys() {
			id, ok := strings.CutPrefix(key, console.TokenPrefix)
			if ok && console.IsMachineID(id) && strings.EqualFold(id, last) == first && len(out) < liveMachinesMax {
				out = append(out, id)
			}
		}
	}
	return out
}

// liveSync keeps one line to each of them, and lets go of the others (signed out, a key taken back).
func (a *ConsoleApp) liveSync() {
	if !a.live.on || a.ctx == nil {
		return
	}
	if a.C.Session.Get().Status == console.StatusOut {
		a.liveStop() // nobody's: the switch stands for the next one who signs in
		return
	}
	want := map[string]bool{}
	for _, id := range a.liveMachines() {
		want[id] = true
		if a.live.lines[id] == nil {
			a.liveOpen(id)
		}
	}
	for id, l := range a.live.lines {
		if !want[id] {
			l.stop()
			delete(a.live.lines, id)
		}
	}
}

func (a *ConsoleApp) liveOpen(id string) {
	ctx, cancel := context.WithCancel(console.Quiet(a.ctx))
	client := api.NewConsole(func() string { return a.C.MachineToken(id) })
	client.HTTP.Transport = a.C.Relay
	client.Enter(api.Scope{Base: a.C.Relay.Base(id)})
	l := &machineLine{stop: cancel}
	if raw, ok := a.C.Kept.Get(liveBookKey + id); ok {
		_ = json.Unmarshal([]byte(raw), &l.book)
	}
	// Only while it is still the machine's line.
	then := func(fn func()) {
		a.update(func() {
			if a.live.lines[id] == l {
				fn()
			}
		})
	}
	l.line = &noteline.Line{
		Dial: func(ctx context.Context, emit func(api.Event), opened func()) error {
			// The relay wants a session that has not run out in the hours since the last dial.
			a.C.Session.Fresh(ctx)
			return client.Stream(ctx, noteline.Path, emit, opened)
		},
		On: noteline.Heard{
			Standing: func(s noteline.Standing) { then(func() { a.liveStand(id, l, s) }) },
			Note:     func(n noteline.Note) { then(func() { a.liveHear(id, l, n) }) },
			Clear: func(tag string) {
				then(func() {
					if book, was := l.book.Clear(tag); was {
						a.liveKeep(id, l, book)
						a.liveTake(id, []string{tag})
					}
				})
			},
			Served: func(yes bool) { then(func() { l.served = yes }) },
		},
	}
	if a.live.lines == nil {
		a.live.lines = map[string]*machineLine{}
	}
	a.live.lines[id] = l
	go l.line.Run(ctx)
}

func (a *ConsoleApp) liveKeep(id string, l *machineLine, book noteline.Book) {
	l.book = book
	raw, err := json.Marshal(book)
	if err == nil {
		err = a.C.Kept.Set(liveBookKey+id, string(raw))
	}
	if err != nil {
		log.Printf("[cookrew] what this phone was told is not kept: %v", err)
	}
}

// liveStand is a line opening: what was missed is told now.
func (a *ConsoleApp) liveStand(id string, l *machineLine, s noteline.Standing) {
	book, show, again, over := l.book.Stand(s)
	// Just come to the app, the capsule is what says what was missed; a line that only dropped while
	// the app is up tells it as ever.
	if !a.live.away && liveWall().Sub(a.live.frontAt) < liveArrival {
		a.liveKeep(id, l, book.Looked())
		return
	}
	a.liveKeep(id, l, book)
	a.liveTake(id, over)
	a.livePost(id, again, true)
	a.livePost(id, show, false)
	if len(show) > 0 {
		a.liveCatchUp()
	}
}

func (a *ConsoleApp) liveHear(id string, l *machineLine, n noteline.Note) {
	book, news := l.book.Hear(n)
	if !news {
		return
	}
	a.liveKeep(id, l, book)
	a.livePost(id, []noteline.Note{n}, false)
	a.liveCatchUp()
}

func (a *ConsoleApp) livePost(machine string, notes []noteline.Note, again bool) {
	if len(notes) == 0 {
		return
	}
	go func() {
		for _, n := range notes {
			note := LiveNote{Key: liveNoteKey(machine, n.Tag), ID: liveNoteKey(machine, n.Tag) + "|" + n.WorkspaceID, Title: n.Title, Text: n.Text, Place: n.Place, Artifact: n.ItemID != "", At: n.At}
			if err := a.PhoneLive.Post(a.ctx, note, again); err != nil {
				log.Printf("[cookrew] a notification was not shown: %v", err)
			}
		}
	}()
}

func (a *ConsoleApp) liveTake(machine string, tags []string) {
	if len(tags) == 0 {
		return
	}
	keys := make([]string, 0, len(tags))
	for _, tag := range tags {
		keys = append(keys, liveNoteKey(machine, tag))
	}
	go func() { _ = a.PhoneLive.Take(a.ctx, keys) }()
}

func liveNoteKey(machine, tag string) string { return liveNoteTag + machine + "|" + tag }

// liveNoteRoute is where a tapped notification goes; false for one that is not a line's.
func liveNoteRoute(id string) (console.Route, bool) {
	rest, ok := strings.CutPrefix(id, liveNoteTag)
	parts := strings.Split(rest, "|")
	if !ok || len(parts) != 3 || !console.IsMachineID(parts[0]) || parts[2] == "" {
		return console.Route{}, false
	}
	route := console.Route{Kind: "machine", Machine: parts[0], Workspace: parts[2], Side: "agents"}
	if agent, is := strings.CutPrefix(parts[1], "agent:"); is {
		route.Agent, route.Full = agent, true
		return route, true
	}
	item, is := strings.CutPrefix(parts[1], "item:")
	route.Item, route.Side = item, "items"
	return route, is
}

// liveTells says the line tells of the machine in scope, so phone_notes.go need not.
func (a *ConsoleApp) liveTells() bool {
	l := a.live.lines[strings.ToLower(a.inScope)]
	return a.live.on && l != nil && l.served
}

// PhoneAway is the app leaving the screen; PhoneFront its coming back.
func (a *ConsoleApp) PhoneAway() {
	if a.PhoneLive != nil && a.update != nil {
		a.update(a.liveAway)
	}
}

func (a *ConsoleApp) PhoneFront() {
	if a.PhoneLive != nil && a.update != nil {
		a.update(a.liveFront)
	}
}

func (a *ConsoleApp) liveAway() {
	if a.live.away {
		return
	}
	a.live.away, a.live.awayAt = true, liveWall()
	a.live.turn++
	a.liveRestIn(liveRestAfter)
	// Its own update, once it is well out of sight (phone_update.go); a beat looks again.
	a.liveAfter(phoneUpdateAway+time.Second, a.phoneUpdateQuietly)
}

// liveAfter calls fn on the UI thread after d, unless the app came back meanwhile.
func (a *ConsoleApp) liveAfter(d time.Duration, fn func()) {
	turn := a.live.turn
	time.AfterFunc(d, func() {
		a.update(func() {
			if a.live.away && a.live.turn == turn {
				fn()
			}
		})
	})
}

func (a *ConsoleApp) liveRestIn(d time.Duration) { a.liveAfter(d, a.liveRest) }

// liveRest puts all but the lines to rest. A machine without a line keeps its canvas's stream, which
// is all that can tell (phone_notes.go), except where its half megabyte a minute is paid for.
func (a *ConsoleApp) liveRest() {
	if a.live.on && (a.liveTells() || a.inScope == "" || a.PhoneLive.Metered()) {
		a.C.Relay.Rest(true)
	}
}

func (a *ConsoleApp) liveFront() {
	if !a.live.away {
		return
	}
	a.live.away, a.live.frontAt = false, liveWall()
	a.live.turn++
	a.C.Relay.Rest(false)
	a.upd.quiet = "" // the next time out of sight may try again
	if !a.live.on {
		return
	}
	for id, l := range a.live.lines {
		if len(l.book.Shown) > 0 {
			a.liveKeep(id, l, l.book.Looked())
		}
		l.line.Kick(false)
	}
	go func() { _ = a.PhoneLive.TakeAll(a.ctx) }()
}

// liveCatchUp lets the canvas read what the note is about, so a tap on it finds it there.
func (a *ConsoleApp) liveCatchUp() {
	if !a.live.away || !a.C.Relay.Resting() {
		return
	}
	every := liveCatchEvery
	if a.PhoneLive.Metered() {
		every = liveCatchMetered
	}
	if liveWall().Sub(a.live.caught) < every {
		return
	}
	a.live.caught = liveWall()
	a.C.Relay.Rest(false)
	a.liveRestIn(liveCatchFor)
}

// liveBeat is the phone waking the app: the lines are looked at again, and so is its own update.
func (a *ConsoleApp) liveBeat(anew bool) {
	if !a.live.on {
		return
	}
	if anew {
		go a.C.Relay.Renew()
	}
	a.liveSync()
	for _, l := range a.live.lines {
		l.line.Kick(anew)
	}
	if a.live.away && liveWall().Sub(a.live.awayAt) > liveRestAfter && liveWall().Sub(a.live.caught) > liveCatchFor {
		a.liveRest() // the wait for it may have slept with the phone
	}
	a.PhoneUpdateWake()
	a.phoneUpdateQuietly()
}

// liveAskOnce turns notifications on the first time the app is in a machine, as an IM does: the
// phone itself asks the person. What they choose there or in the menu stands.
func (a *ConsoleApp) liveAskOnce() {
	if a.PhoneLive == nil || a.PhoneNotes == nil || a.live.asked || a.live.away {
		return
	}
	if _, chosen := a.C.Kept.Get(phoneNotesKept); chosen {
		return
	}
	a.live.asked = true
	a.phoneNotesPress("on")
}
