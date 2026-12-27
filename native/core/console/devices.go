package console

import (
	"context"
	"encoding/json"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// THE ACCOUNT'S MACHINES AS THE CONSOLE SHOWS THEM (console-devices.ts): the
// registry's list every minute, and past the gate each readable machine's own
// summary every five seconds while the level is on screen.

const (
	AccountEvery       = 60 * time.Second
	SummaryEvery       = 5 * time.Second
	ReaskAfterRefusal  = 5 * time.Second
	machineWordsMax    = 160
	MinMachineVersion  = "0.6.0"
	DevicesUnreachable = "Cookrew’s registry is not answering. What is shown may be out of date."
	DevicesNoKey       = "This browser has no key for Cookrew. Sign out and in again."
)

// DevicesCopy is console-devices.ts · DEVICES_COPY's sentences with a name.
func copyOutdated(name string) string { return "Update Cookrew on " + name + "." }
func copyOffline(name string) string  { return "Open Cookrew on " + name + "." }
func copySilent(name string) string   { return name + " is not answering." }
func copyReproof(name string) string {
	return name + " did not take this browser’s pass. Sign out and in to prove it’s you again."
}
func copySays(name, words string) string { return name + " says: " + jsSlice(words, machineWordsMax) }

// NotRespondingWords is a sandbox the registry no longer hears from: since when (lastSeen, ms; 0 unknown).
// The same words on the Room panel's line and the console's landing page.
func NotRespondingWords(lastSeen float64, now time.Time) string {
	if lastSeen <= 0 {
		return "Not responding. Remove it and start a new one."
	}
	at := time.UnixMilli(int64(lastSeen)).In(now.Location())
	when := at.Format("15:04")
	if at.Year() != now.Year() || at.YearDay() != now.YearDay() {
		when = at.Format("Jan 2 15:04")
	}
	return "Not responding since " + when + ". Remove it and start a new one."
}

// SignedOutWords is machine-words.ts · signedOutWords.
func SignedOutWords(name, os string) string {
	step := "Run cookrew login on it"
	if os == "darwin" || os == "win32" {
		step = "Open Cookrew on it and sign in"
	}
	return name + " is signed out. " + step + "."
}

var semver = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$`)

// MachineOutdated is machine-version.ts · machineOutdated.
func MachineOutdated(version *string) bool {
	if version == nil {
		return true
	}
	have := semver.FindStringSubmatch(*version)
	if have == nil {
		return true
	}
	want := []float64{0, 6, 0}
	for i := 0; i < 3; i++ {
		n, _ := strconv.ParseFloat(have[i+1], 64)
		if n != want[i] {
			return n < want[i]
		}
	}
	return false
}

// StandingOf is console-devices.ts · standingOf.
func StandingOf(row AccountMachine, open, read bool, block *Block) (standing, say string) {
	os := ""
	if row.Profile != nil {
		os = row.Profile.OS
	}
	if !row.Online && row.Sandbox != nil {
		// Its order may still say ready: nothing tells the registry a sandbox died (owner 12-20, L455).
		var seen float64
		if row.LastSeenAt != nil {
			seen = *row.LastSeenAt
		}
		return "offline", NotRespondingWords(seen, time.Now())
	}
	if !row.Online {
		if row.SignedIn != nil && !*row.SignedIn {
			return "offline", SignedOutWords(row.Name, os)
		}
		return "offline", copyOffline(row.Name)
	}
	if MachineOutdated(row.AppVersion) {
		return "outdated", copyOutdated(row.Name)
	}
	if !open {
		return "locked", ""
	}
	if read {
		return "live", ""
	}
	if block != nil {
		switch block.Kind {
		case "refused":
			return "blocked", copySays(row.Name, block.Message)
		case "page":
			// A pairing sentence is the banner's to say in full, with its button: the tile says it in one line.
			if NeedsPairing(block.Message) {
				return "blocked", SealedOnlyTile
			}
			return "blocked", block.Message
		case "offline":
			return "blocked", copySilent(row.Name)
		case "needs-proof":
			return "blocked", copyReproof(row.Name)
		case "no-device":
			return "blocked", DevicesNoKey
		}
	}
	return "reading", ""
}

func readable(row AccountMachine) bool { return row.Online && !MachineOutdated(row.AppVersion) }

// ConsoleMachine is one machine as the page knows it.
type ConsoleMachine struct {
	Row      AccountMachine
	Standing string
	Say      string
	// Snapshot is its own fleet summary, only when it is live.
	Snapshot json.RawMessage
	// SandboxOn names the machine that made a sandbox; SandboxCloud the account that hosts one.
	SandboxOn, SandboxCloud string
}

// DevicesState is the level's state: loading, ready or failed.
type DevicesState struct {
	Status   string
	Machines []ConsoleMachine
	Error    string
}

// DevicesDeps is everything outside.
type DevicesDeps struct {
	Account     func(ctx context.Context) AccountAnswer
	FleetOf     func(ctx context.Context, id string) json.RawMessage
	Why         func(id string) *Block
	GateOpen    func() bool
	OnReproof   func()
	OnSignedOut func()
}

// Devices is the account's machines, kept current.
type Devices struct {
	d DevicesDeps

	mu           sync.Mutex
	rows         []AccountMachine
	answered     bool
	err          string
	snapshots    map[string]json.RawMessage
	state        DevicesState
	running      int
	watching     int
	stopAccount  context.CancelFunc
	summaries    context.Context // of every summary read: it ends with the level's watch
	stopSummary  context.CancelFunc
	asking       map[string]bool
	reproofAsked bool
	passRefused  map[string]bool
	lineLost     map[string]bool
	lossAskedAt  time.Time
	gateWasOpen  bool
	era, listEra int
	listeners    map[int]func()
	nextID       int
}

// NewDevices makes the level's state.
func NewDevices(d DevicesDeps) *Devices {
	return &Devices{d: d, state: DevicesState{Status: "loading"}, snapshots: map[string]json.RawMessage{}, asking: map[string]bool{},
		passRefused: map[string]bool{}, lineLost: map[string]bool{}, listeners: map[int]func(){}}
}

func (v *Devices) Get() DevicesState {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.state
}

func (v *Devices) Subscribe(fn func()) func() {
	v.mu.Lock()
	defer v.mu.Unlock()
	id := v.nextID
	v.nextID++
	v.listeners[id] = fn
	return func() {
		v.mu.Lock()
		delete(v.listeners, id)
		v.mu.Unlock()
	}
}

func sandboxHostOf(m AccountMachine, rows []AccountMachine) string {
	if m.Sandbox == nil || m.Sandbox.HostedBy != nil {
		return ""
	}
	for _, r := range rows {
		if equalFold(r.ID, m.Sandbox.By) {
			return r.Name
		}
	}
	return "another computer"
}

func equalFold(a, b string) bool { return strings.EqualFold(a, b) }

// compose remakes the state; called with mu held, it answers the listeners to call.
func (v *Devices) compose() []func() {
	open := v.d.GateOpen()
	machines := make([]ConsoleMachine, 0, len(v.rows))
	for _, row := range v.rows {
		snap, has := v.snapshots[row.ID]
		read := open && has && readable(row)
		var block *Block
		if open {
			block = v.d.Why(row.ID)
		}
		standing, say := StandingOf(row, open, read, block)
		m := ConsoleMachine{Row: row, Standing: standing, Say: say, SandboxOn: sandboxHostOf(row, v.rows)}
		if row.Sandbox != nil && row.Sandbox.HostedBy != nil {
			m.SandboxCloud = row.Sandbox.HostedBy.Account
		}
		if standing == "live" {
			m.Snapshot = snap
		}
		machines = append(machines, m)
	}
	status := "loading"
	if v.answered {
		status = "ready"
	} else if v.err != "" {
		status = "failed"
	}
	next := DevicesState{status, machines, v.err}
	if reflect.DeepEqual(next, v.state) {
		return nil
	}
	v.state = next
	out := make([]func(), 0, len(v.listeners))
	for _, fn := range v.listeners {
		out = append(out, fn)
	}
	return out
}

func (v *Devices) askAccount(ctx context.Context) {
	if v.readAccount(ctx, 0) {
		v.askSummaries()
	}
}

// readAccount reads the account's list and says whether this read's own answer is now the list.
// within, when set, bounds the read alone: what follows a refusal keeps ctx.
func (v *Devices) readAccount(ctx context.Context, within time.Duration) bool {
	v.mu.Lock()
	if v.running == 0 {
		v.mu.Unlock()
		return false
	}
	v.listEra++
	mine := v.listEra
	v.mu.Unlock()
	readCtx := ctx
	if within > 0 {
		var cancel context.CancelFunc
		readCtx, cancel = context.WithTimeout(ctx, within)
		defer cancel()
	}
	answer := v.d.Account(readCtx)
	v.mu.Lock()
	if mine != v.listEra || v.running == 0 {
		v.mu.Unlock()
		return false
	}
	if answer.OK {
		v.rows, v.answered, v.err = answer.Machines, true, ""
		known := map[string]bool{}
		for _, r := range v.rows {
			known[r.ID] = true
		}
		for id := range v.snapshots {
			if !known[id] {
				delete(v.snapshots, id)
			}
		}
		fns := v.compose()
		v.mu.Unlock()
		call(fns)
		return true
	}
	v.err = DevicesUnreachable
	fns := v.compose()
	v.mu.Unlock()
	call(fns)
	if answer.Reason == "signed-out" {
		v.d.OnSignedOut()
		time.AfterFunc(ReaskAfterRefusal, func() { v.askAccount(ctx) })
	}
	return false
}

func (v *Devices) askOne(ctx context.Context, id string) {
	v.mu.Lock()
	// A level left between its list and this read asks nothing: the read would end at once, and stand
	// as the next watch's own, which would then wait for its next turn.
	if v.asking[id] || ctx.Err() != nil {
		v.mu.Unlock()
		return
	}
	mine := v.era
	v.asking[id] = true
	v.mu.Unlock()
	read := v.d.FleetOf(ctx, id)
	if record(read) == nil {
		read = nil
	}
	why := v.d.Why(id)
	v.mu.Lock()
	if mine != v.era {
		v.mu.Unlock()
		return
	}
	delete(v.asking, id)
	if read != nil {
		v.snapshots[id] = read
		delete(v.lineLost, id)
	} else {
		delete(v.snapshots, id)
	}
	reask := false
	if read == nil && why != nil && why.Kind == "offline" && !v.lineLost[id] {
		v.lineLost[id] = true
		if time.Since(v.lossAskedAt) >= SummaryEvery {
			v.lossAskedAt = time.Now()
			reask = true
		}
	}
	reproof := false
	if read == nil && why != nil && why.Kind == "needs-proof" {
		v.passRefused[id] = true
		if !v.reproofAsked {
			v.reproofAsked, reproof = true, true
		}
	}
	fns := v.compose()
	v.mu.Unlock()
	call(fns)
	if reask {
		go v.askAccount(ctx)
	}
	if reproof {
		v.d.OnReproof()
	}
}

// askSummaries asks each readable machine for its fleet while the level is on screen, whoever set it
// going: a machine entered ends the reads under way. A phone opens its last machine the moment the
// account's list is there, and that machine's whole fleet crossed a slow line beside its own feed's.
func (v *Devices) askSummaries() {
	v.mu.Lock()
	if v.running == 0 || v.watching == 0 || !v.d.GateOpen() {
		v.mu.Unlock()
		return
	}
	ctx := v.summaries
	var ids []string
	for _, r := range v.rows {
		if readable(r) && !v.passRefused[r.ID] {
			ids = append(ids, r.ID)
		}
	}
	v.mu.Unlock()
	var wg sync.WaitGroup
	for _, id := range ids {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v.askOne(ctx, id)
		}()
	}
	wg.Wait()
}

func every(ctx context.Context, d time.Duration, fn func()) {
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			fn()
		}
	}
}

// Start begins asking the registry (signed in); the answer stops.
func (v *Devices) Start() func() {
	v.mu.Lock()
	v.running++
	if v.running == 1 {
		v.gateWasOpen = v.d.GateOpen()
		ctx, cancel := context.WithCancel(context.Background())
		v.stopAccount = cancel
		go v.askAccount(ctx)
		go every(ctx, AccountEvery, func() { v.askAccount(ctx) })
	}
	v.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			v.mu.Lock()
			v.running--
			if v.running > 0 {
				v.mu.Unlock()
				return
			}
			v.stopAccount()
			v.listEra++
			v.era++
			v.asking = map[string]bool{}
			v.rows, v.answered, v.err = nil, false, ""
			v.snapshots, v.passRefused, v.lineLost = map[string]json.RawMessage{}, map[string]bool{}, map[string]bool{}
			v.lossAskedAt, v.reproofAsked = time.Time{}, false
			fns := v.compose()
			v.mu.Unlock()
			call(fns)
		})
	}
}

// Watch asks each readable machine for its summary while the level is on screen.
func (v *Devices) Watch() func() {
	v.mu.Lock()
	v.watching++
	if v.watching == 1 {
		ctx, cancel := context.WithCancel(context.Background())
		v.summaries, v.stopSummary = ctx, cancel
		go v.askSummaries()
		go every(ctx, SummaryEvery, v.askSummaries)
	}
	v.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			v.mu.Lock()
			v.watching--
			if v.watching == 0 {
				v.stopSummary()
				v.era++
				v.asking = map[string]bool{}
			}
			v.mu.Unlock()
		})
	}
}

// GateChanged follows the gate: closed, nothing inside is kept.
func (v *Devices) GateChanged() {
	open := v.d.GateOpen()
	v.mu.Lock()
	if open && !v.gateWasOpen {
		v.reproofAsked = false
		v.passRefused = map[string]bool{}
	}
	if !open {
		v.era++
		v.asking = map[string]bool{}
		v.snapshots = map[string]json.RawMessage{}
	}
	changed := open != v.gateWasOpen
	v.gateWasOpen = open
	fns := v.compose()
	v.mu.Unlock()
	call(fns)
	if changed {
		go v.askSummaries()
	}
}

// Refresh asks the registry now.
func (v *Devices) Refresh() { go v.askAccount(context.Background()) }

// Reread asks the registry for the list now and says whether its own answer is the list: not
// when the registry refused or did not answer in time, nor when a later read overtook it. What
// each machine says of itself is read after it, and not waited for.
func (v *Devices) Reread(ctx context.Context) bool {
	if !v.readAccount(ctx, RegistryAnswerTimeout) {
		return false
	}
	go v.askSummaries()
	return true
}
