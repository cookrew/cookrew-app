package console

import (
	"context"
	"net/url"
	"sync"
	"time"
)

// View is the screen the console shows (console-navigator.ts · ConsoleView):
// starting, sign-in, devices (Wants: a machine the address names, waiting for
// the gate), entering, machine, invite (a room's invite link: its own page,
// signed in or not).
type View struct {
	Kind    string `json:"kind"`
	Wants   string `json:"wants,omitempty"`
	Machine string `json:"machine,omitempty"`
	// SelectedSandbox: on devices, the shared sandbox the address selects (?sandbox=).
	SelectedSandbox string `json:"selectedSandbox,omitempty"`
}

// Act is what the navigator asks done: none, leave, open-door, enter, back.
type Act struct {
	Kind    string `json:"kind"`
	Machine string `json:"machine,omitempty"`
	Notice  string `json:"notice,omitempty"`
}

// Door is a machine's door as far as it was asked: asking, open, refused.
type Door struct {
	Machine string `json:"machine"`
	State   string `json:"state"`
	Message string `json:"message,omitempty"`
}

// NotYours is console-navigator.ts · NOT_YOURS.
const NotYours = "That machine is not one of this account’s."

// NavMachine is what the navigator reads of a machine.
type NavMachine struct {
	ID, Name, Standing, Say string
}

// DecideView is console-navigator.ts · decideView.
func DecideView(session, gate string, route Route, devicesStatus string, machines []NavMachine, entered string, door *Door) (View, Act) {
	none := Act{Kind: "none"}
	leaveOr := func(a Act) Act {
		if entered != "" {
			return Act{Kind: "leave"}
		}
		return a
	}
	if session == StatusStarting {
		return View{Kind: "starting"}, none
	}
	// An invite link is its own page, before and after signing in: no machine is in scope on it.
	if route.Kind == "invite" {
		return View{Kind: "invite"}, leaveOr(none)
	}
	if session == StatusOut {
		return View{Kind: "sign-in"}, leaveOr(none)
	}
	if route.Kind != "machine" {
		v := View{Kind: "devices"}
		if route.Kind == "devices" {
			v.SelectedSandbox = route.SelectedSandbox
		}
		return v, leaveOr(none)
	}
	wanted := route.Machine
	if gate != "open" || devicesStatus == "failed" {
		return View{Kind: "devices", Wants: wanted}, leaveOr(none)
	}
	entering := View{Kind: "entering", Machine: wanted}
	if devicesStatus == "loading" {
		return entering, none
	}
	var m *NavMachine
	for i := range machines {
		if machines[i].ID == wanted {
			m = &machines[i]
		}
	}
	back := func(notice string) (View, Act) { return View{Kind: "devices"}, Act{Kind: "back", Notice: notice} }
	if m == nil {
		return back(NotYours)
	}
	if m.Standing != "live" && m.Standing != "reading" {
		if m.Say != "" {
			return back(m.Say)
		}
		return back(m.Name + " cannot be opened right now.")
	}
	if entered != "" && entered != wanted {
		return entering, Act{Kind: "leave"}
	}
	var d *Door
	if door != nil && door.Machine == wanted {
		d = door
	}
	if d == nil {
		return entering, Act{Kind: "open-door", Machine: wanted}
	}
	if d.State == "asking" {
		return entering, none
	}
	if d.State == "refused" {
		if d.Message != "" {
			return back(d.Message)
		}
		return back(m.Name + " did not let this browser in.")
	}
	if entered != wanted {
		return entering, Act{Kind: "enter", Machine: wanted}
	}
	return View{Kind: "machine", Machine: wanted}, none
}

// UntoldSignOut is console-runtime.ts · UNTOLD_SIGN_OUT.
const UntoldSignOut = "Signed out on this browser. Cookrew’s registry could not be reached to end the sign-in, so this browser’s key was erased instead."

// DoorAnswer is a door's answer: open, needs-proof, or refused (From: machine or page).
type DoorAnswer struct {
	Kind, From, Message string
}

// Router is the page's address.
type Router interface {
	Get() Route
	Go(Route)
	Subscribe(func()) func()
}

// MemRouter is an address in memory (tests; the history port wraps it in a browser).
type MemRouter struct {
	mu        sync.Mutex
	route     Route
	listeners map[int]func()
	next      int
	// OnGo is told every new address (the browser's history).
	OnGo func(Route)
}

func NewMemRouter(r Route) *MemRouter { return &MemRouter{route: r, listeners: map[int]func(){}} }

func (m *MemRouter) Get() Route {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.route
}

func (m *MemRouter) Go(r Route) {
	m.mu.Lock()
	if r.Path() == m.route.Path() && r.Kind == m.route.Kind && r.Full == m.route.Full {
		m.mu.Unlock()
		return
	}
	m.route = r
	fns := make([]func(), 0, len(m.listeners))
	for _, fn := range m.listeners {
		fns = append(fns, fn)
	}
	onGo := m.OnGo
	m.mu.Unlock()
	if onGo != nil {
		onGo(r)
	}
	call(fns)
}

func (m *MemRouter) Subscribe(fn func()) func() {
	m.mu.Lock()
	defer m.mu.Unlock()
	id := m.next
	m.next++
	m.listeners[id] = fn
	return func() {
		m.mu.Lock()
		delete(m.listeners, id)
		m.mu.Unlock()
	}
}

// RuntimeDeps wires the runtime.
type RuntimeDeps struct {
	Session        *Session
	Gate           *Gate
	Devices        *Devices
	Router         Router
	OpenDoor       func(ctx context.Context, machineID string, explicit bool) DoorAnswer
	ForgetDoor     func(machineID string)
	EnterScope     func(machineID string)
	TakeSeat       func(workspaceID string)
	ForgetMachines func()
	Now            func() time.Time
}

// RetryWindow is console-runtime.ts · RETRY_WINDOW_MS.
const RetryWindow = 60 * time.Second

// Runtime decides what the console shows and does what that takes (console-runtime.ts).
type Runtime struct {
	d RuntimeDeps

	mu          sync.Mutex
	view        View
	notice      string
	entered     string
	door        *Door
	booted      bool
	stopDevices func()
	retried     *struct {
		machine string
		at      time.Time
	}
	reasking string
	// A machine the address names and the list does not hold: the list is read once more before
	// the person is told it is not theirs. seeking is the read under way and seekSeq its number
	// (a read that comes back under another number is nobody's), sought the machine a list came
	// back without, unread the one whose list could not be had.
	seeking   string
	seekSeq   int
	sought    string
	unread    string
	deciding  bool
	again     bool
	listeners map[int]func()
	nextID    int
}

func NewRuntime(d RuntimeDeps) *Runtime {
	if d.Now == nil {
		d.Now = time.Now
	}
	return &Runtime{d: d, view: View{Kind: "starting"}, listeners: map[int]func(){}}
}

// State is the view and the notice over it.
func (r *Runtime) State() (View, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.view, r.notice
}

func (r *Runtime) Subscribe(fn func()) func() {
	r.mu.Lock()
	defer r.mu.Unlock()
	id := r.nextID
	r.nextID++
	r.listeners[id] = fn
	return func() {
		r.mu.Lock()
		delete(r.listeners, id)
		r.mu.Unlock()
	}
}

// tell is called with mu held.
func (r *Runtime) tell(v View, notice string) []func() {
	if v == r.view && notice == r.notice {
		return nil
	}
	r.view, r.notice = v, notice
	out := make([]func(), 0, len(r.listeners))
	for _, fn := range r.listeners {
		out = append(out, fn)
	}
	return out
}

func (r *Runtime) nameOf(id string) string {
	for _, m := range r.d.Devices.Get().Machines {
		if m.Row.ID == id {
			return m.Row.Name
		}
	}
	return "That machine"
}

func (r *Runtime) leaveScope() {
	r.door = nil
	if r.entered == "" {
		return
	}
	r.entered = ""
	r.d.EnterScope("")
}

func (r *Runtime) askDoor(id string) {
	explicit := r.reasking != id
	r.reasking = ""
	r.door = &Door{Machine: id, State: "asking"}
	go func() {
		answer := r.d.OpenDoor(context.Background(), id, explicit)
		waiting := func() bool { return r.door != nil && r.door.Machine == id && r.door.State == "asking" }
		r.mu.Lock()
		if !waiting() {
			r.mu.Unlock()
			return
		}
		if answer.Kind == "needs-proof" {
			r.mu.Unlock()
			r.d.Gate.Check(context.Background())
			r.mu.Lock()
			if !waiting() {
				r.mu.Unlock()
				return
			}
			if r.d.Gate.Get().Status == "open" {
				// The level's own sentence for it (StandingOf): a page that shows one does not say the other beside it.
				r.door = &Door{Machine: id, State: "refused", Message: copyReproof(r.nameOf(id))}
			} else {
				r.door = nil
			}
			r.mu.Unlock()
			r.evaluate()
			return
		}
		if answer.Kind == "open" {
			r.door = &Door{Machine: id, State: "open"}
		} else {
			said := answer.Message
			if answer.From == "machine" {
				said = r.nameOf(id) + " says: " + jsSlice(answer.Message, machineWordsMax)
			}
			r.door = &Door{Machine: id, State: "refused", Message: said}
		}
		r.mu.Unlock()
		r.evaluate()
	}()
}

func (r *Runtime) navMachines() (string, []NavMachine) {
	st := r.d.Devices.Get()
	out := make([]NavMachine, len(st.Machines))
	for i, m := range st.Machines {
		out[i] = NavMachine{m.Row.ID, m.Row.Name, m.Standing, m.Say}
	}
	return st.Status, out
}

func (r *Runtime) evaluate() {
	r.mu.Lock()
	if !r.booted {
		r.mu.Unlock()
		return
	}
	if r.deciding {
		r.again = true
		r.mu.Unlock()
		return
	}
	r.deciding = true
	var fns []func()
	for {
		r.again = false
		fns = append(fns, r.decide()...)
		if !r.again {
			break
		}
	}
	r.deciding = false
	r.mu.Unlock()
	call(fns)
}

// decide is called with mu held; it releases it around what it calls outside.
func (r *Runtime) decide() []func() {
	for turn := 0; turn < 8; turn++ {
		route := r.d.Router.Get()
		status, machines := r.navMachines()
		status = r.seek(route, status, machines)
		view, act := DecideView(r.d.Session.Get().Status, r.d.Gate.Get().Status, route, status, machines, r.entered, r.door)
		switch act.Kind {
		case "none":
			if view.Kind != "entering" && view.Kind != "machine" && r.door != nil && r.door.State == "asking" {
				r.door = nil
			}
			return r.tell(view, r.notice)
		case "leave":
			r.leaveScope()
		case "open-door":
			r.askDoor(act.Machine)
			return r.tell(view, r.notice)
		case "enter":
			r.entered = act.Machine
			r.d.EnterScope(act.Machine)
			if route.Kind == "machine" && route.Workspace != "" && r.d.TakeSeat != nil {
				r.d.TakeSeat(route.Workspace)
			}
		case "back":
			r.leaveScope()
			r.notice = act.Notice
			r.mu.Unlock()
			r.d.Router.Go(DevicesRoute)
			r.mu.Lock()
		}
	}
	status, machines := r.navMachines()
	view, _ := DecideView(r.d.Session.Get().Status, r.d.Gate.Get().Status, r.d.Router.Get(), status, machines, r.entered, r.door)
	return r.tell(view, r.notice)
}

// seek is called with mu held. A machine that joined the account after the list was read (a
// sandbox opened the moment its order is ready) is not in it yet: the list is asked once more,
// and the view waits as it does for a first read. Only a list that came back without the machine
// says it is not this account's; a list that could not be had says the machines cannot be read.
func (r *Runtime) seek(route Route, status string, machines []NavMachine) string {
	if route.Kind != "machine" {
		if r.seeking != "" || r.sought != "" || r.unread != "" {
			r.seekSeq++
			r.seeking, r.sought, r.unread = "", "", ""
		}
		return status
	}
	wanted := route.Machine
	if status != "ready" {
		return status
	}
	for _, m := range machines {
		if m.ID == wanted {
			return status
		}
	}
	if r.sought == wanted {
		return status
	}
	if r.unread == wanted {
		return "failed"
	}
	if r.seeking != wanted {
		r.seekSeq++
		r.seeking, r.sought, r.unread = wanted, "", ""
		go r.reread(wanted, r.seekSeq)
	}
	return "loading"
}

// SeekTries is how often the list is asked for a machine it does not hold, SeekPause the wait between.
const SeekTries = 3

var SeekPause = time.Second

func (r *Runtime) reread(wanted string, seq int) {
	mine := func() bool {
		r.mu.Lock()
		defer r.mu.Unlock()
		return r.seekSeq == seq
	}
	read := false
	for try := 0; try < SeekTries && !read; try++ {
		if try > 0 {
			time.Sleep(SeekPause)
		}
		if !mine() {
			return
		}
		read = r.d.Devices.Reread(context.Background())
	}
	r.mu.Lock()
	if r.seekSeq != seq {
		r.mu.Unlock()
		return
	}
	r.seeking = ""
	if read {
		r.sought = wanted
	} else {
		r.unread = wanted
	}
	r.mu.Unlock()
	r.evaluate()
}

func (r *Runtime) onSession() {
	status := r.d.Session.Get().Status
	r.mu.Lock()
	if status == StatusIn && r.stopDevices == nil {
		r.mu.Unlock()
		go r.d.Gate.Check(context.Background())
		stop := r.d.Devices.Start()
		r.mu.Lock()
		r.stopDevices = stop
	}
	if status == StatusOut {
		wasIn := r.stopDevices != nil
		stop := r.stopDevices
		r.stopDevices = nil
		r.leaveScope()
		r.retried = nil
		r.mu.Unlock()
		if stop != nil {
			stop()
		}
		r.d.Gate.Forget()
		r.d.ForgetMachines()
		if wasIn {
			r.d.Router.Go(DevicesRoute)
		}
		r.mu.Lock()
	}
	r.mu.Unlock()
	r.evaluate()
}

// Boot reads the session, completes a round trip that came back, and starts deciding.
func (r *Runtime) Boot(ctx context.Context) {
	first := r.d.Router.Get()
	r.d.Session.Boot(ctx)
	if first.Kind == "auth-complete" {
		r.complete(ctx, first)
	}
	r.boot()
}

// Collect takes a sign-in the phone's browser answered for this app, and goes where
// it was going. Waiting says to ask again; false once it is done, over, or none.
func (r *Runtime) Collect(ctx context.Context) (waiting bool) {
	got := r.d.Session.Collect(ctx)
	if got.Waiting || got.None {
		return got.Waiting
	}
	r.land(ctx, got.CompleteResult)
	r.evaluate()
	return false
}

// complete spends the code that came back and goes where the sign-in was going.
func (r *Runtime) complete(ctx context.Context, first Route) {
	r.land(ctx, r.d.Session.Complete(ctx, BackOf(first)))
}

// land is a finished round trip: its pass taken, its word said, and its page shown.
func (r *Runtime) land(ctx context.Context, done CompleteResult) {
	{
		if done.OK && done.Grant != nil {
			r.d.Gate.Took(ctx, *done.Grant)
		}
		if !done.OK && done.Message != copyCancelled {
			r.mu.Lock()
			r.notice = done.Message
			r.mu.Unlock()
		}
		back, _ := url.Parse("https://console.invalid" + done.ReturnTo)
		search := ""
		if back != nil && back.RawQuery != "" {
			search = "?" + back.RawQuery
		}
		path := "/"
		if back != nil {
			path = back.EscapedPath()
		}
		r.d.Router.Go(ParseRoute(path, search))
	}
}

// boot is Boot's rest: listening, and the first decision.
func (r *Runtime) boot() {
	r.mu.Lock()
	r.booted = true
	fns := make([]func(), 0, len(r.listeners))
	for _, fn := range r.listeners {
		fns = append(fns, fn)
	}
	r.mu.Unlock()
	r.d.Session.Subscribe(r.onSession)
	r.d.Gate.Subscribe(func() {
		r.d.Devices.GateChanged()
		r.evaluate()
	})
	r.d.Devices.Subscribe(r.evaluate)
	r.d.Router.Subscribe(r.evaluate)
	r.onSession()
	call(fns)
}

// SignIn opens a sign-in that comes back here.
func (r *Runtime) SignIn(ctx context.Context) StartResult {
	return r.d.Session.SignIn(ctx, r.d.Router.Get().Path())
}

// SignOut ends the sign-in; a sign-out the registry was not told of is said.
func (r *Runtime) SignOut(ctx context.Context) {
	if !r.d.Session.SignOut(ctx) {
		r.mu.Lock()
		fns := r.tell(r.view, UntoldSignOut)
		r.mu.Unlock()
		call(fns)
	}
}

// Open goes into a machine (a workspace of it, an agent of that).
func (r *Runtime) Open(machineID, workspaceID, side, agentID string) {
	r.OpenAt(machineID, workspaceID, side, agentID, "")
}

// OpenAt is console-runtime.ts · open with its itemId: an artifact of a
// workspace opens at its own full view (the items side). An agent named wins
// over an item, and neither stands without a workspace.
func (r *Runtime) OpenAt(machineID, workspaceID, side, agentID, itemID string) {
	r.mu.Lock()
	r.retried = nil
	r.reasking = ""
	if r.door != nil && r.door.State == "refused" {
		r.door = nil
	}
	fns := r.tell(r.view, "")
	r.mu.Unlock()
	call(fns)
	if workspaceID == "" {
		agentID = ""
	}
	if workspaceID == "" || agentID != "" {
		itemID = ""
	}
	switch {
	case itemID != "":
		side = "items"
	case side == "" || workspaceID == "" || agentID != "":
		side = "agents"
	}
	r.d.Router.Go(Route{Kind: "machine", Machine: machineID, Workspace: workspaceID, Agent: agentID, Side: side, Full: agentID != "", Item: itemID})
}

// Leave goes back to the account's machines.
func (r *Runtime) Leave() { r.d.Router.Go(DevicesRoute) }

// KeyRefused: the machine in scope refused this browser's key. Its door is asked again, once a minute.
func (r *Runtime) KeyRefused(machineID string) {
	r.mu.Lock()
	if r.entered != machineID {
		r.mu.Unlock()
		return
	}
	r.d.ForgetDoor(machineID)
	now := r.d.Now()
	repeat := r.retried != nil && r.retried.machine == machineID && now.Sub(r.retried.at) < RetryWindow
	r.retried = &struct {
		machine string
		at      time.Time
	}{machineID, now}
	r.reasking = machineID
	if repeat {
		r.reasking = ""
	}
	r.leaveScope()
	if repeat {
		r.door = &Door{Machine: machineID, State: "refused", Message: r.nameOf(machineID) + " did not let this browser in."}
	}
	r.mu.Unlock()
	r.evaluate()
}

// DismissNotice takes the notice away.
func (r *Runtime) DismissNotice() {
	r.mu.Lock()
	fns := r.tell(r.view, "")
	r.mu.Unlock()
	call(fns)
}
