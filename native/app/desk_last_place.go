package app

import (
	"encoding/json"
	"time"
)

// THE DESKTOP OPENS WHERE IT WAS LEFT (owner 12-20, L441; the phone app already
// does: phone_home.go · phonePickMachine). The window keeps the machine it was in
// (another machine of the account, a sandbox; "" for this one) and the workspace
// open there. On launch, once the account's machines are read, a kept machine that
// is listed and online is entered again and its workspace opened. One it cannot
// reach in deskPlaceWait is left alone: the window opens as before, nothing said.
// Nothing is hidden or chosen for the owner beyond that (no fallback rule).

// deskPlaceKey is where the place is kept (the desktop's kept.json).
const deskPlaceKey = "cookrew.desk.lastPlace"

// deskPlaceWait is how long after launch the kept machine may still come online to be entered.
var deskPlaceWait = 45 * time.Second

// deskPlace is the place kept: a machine of the account ("" for this one) and a workspace on it.
type deskPlace struct {
	Machine   string `json:"machine,omitempty"`
	Workspace string `json:"workspace,omitempty"`
}

// deskPlaceState is the launch's return and the place written last.
type deskPlaceState struct {
	since   time.Time
	decided bool      // the launch's return is done with (made, not possible, or the owner moved first)
	wantWS  string    // the workspace to open once the entered machine's app reads its workspaces
	written deskPlace // the place last kept
}

// deskPlacePass runs each frame of the window: the launch's return, then keeping where it is.
func (s *Store) deskPlacePass() {
	if s.Kept == nil || s.p6.guestIn || s.OpenMachine != nil {
		return // a guest's own store, or the phone app (it keeps its own)
	}
	d := &s.deskPlace
	if d.since.IsZero() {
		d.since = time.Now()
	}
	if !d.decided {
		s.deskPlaceReturn(d)
		return
	}
	s.deskPlaceOpenWorkspace(d)
	s.deskPlaceKeep(d)
}

// keptDeskPlace is the place an earlier run kept.
func (s *Store) keptDeskPlace() (deskPlace, bool) {
	raw, ok := s.Kept.Get(deskPlaceKey)
	if !ok {
		return deskPlace{}, false
	}
	var p deskPlace
	if json.Unmarshal([]byte(raw), &p) != nil {
		return deskPlace{}, false
	}
	return p, true
}

// deskPlaceReturn enters the kept machine once it is listed and online.
func (s *Store) deskPlaceReturn(d *deskPlaceState) {
	p, ok := s.keptDeskPlace()
	if ok {
		d.written = p
	}
	if !ok || p.Machine == "" || s.p6.guest != nil || s.p6.visits > 0 {
		d.decided = true // nothing to return to, or the owner went somewhere first
		return
	}
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.ID != p.Machine {
			continue
		}
		if m.Local {
			d.decided = true
			return
		}
		if m.Online {
			d.decided, d.wantWS = true, p.Workspace
			s.enterMachine(m.ID)
			if g := s.p6.guest; g != nil {
				g.auto = true
			}
			return
		}
	}
	if time.Since(d.since) > deskPlaceWait {
		d.decided = true
	}
}

// deskPlaceOpenWorkspace opens the kept workspace in the machine entered at launch, once its app reads it.
func (s *Store) deskPlaceOpenWorkspace(d *deskPlaceState) {
	if d.wantWS == "" {
		return
	}
	g := s.p6.guest
	if g == nil || !g.auto {
		d.wantWS = ""
		return
	}
	if g.state == "failed" {
		d.wantWS = ""
		s.leaveMachine() // entered by itself, it leaves by itself: no failed page at launch
		return
	}
	st := g.st
	if g.state != "open" || st == nil || st.pending {
		return
	}
	// Its list (/api/workspaces) says what is there; its fleet feed may still be arriving.
	list := st.List.Workspaces
	if len(list) == 0 {
		return
	}
	for _, w := range list {
		if w.ID == d.wantWS && st.open != d.wantWS {
			st.openCrew(d.wantWS)
		}
	}
	d.wantWS = ""
}

// deskPlaceKeep writes where the window is, when it has changed.
func (s *Store) deskPlaceKeep(d *deskPlaceState) {
	if d.wantWS != "" {
		return // still on the way to the kept place
	}
	st, now := s, deskPlace{}
	if g := s.p6.guest; g != nil {
		if g.state != "open" || g.st == nil {
			return
		}
		st, now.Machine = g.st, g.id
	}
	ws := st.openWorkspace()
	if ws == nil {
		return
	}
	now.Workspace = ws.ID
	if now == d.written {
		return
	}
	raw, err := json.Marshal(now)
	if err != nil {
		return
	}
	if s.Kept.Set(deskPlaceKey, string(raw)) == nil {
		d.written = now
	}
}
