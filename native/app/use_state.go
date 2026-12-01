package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The remote desk's state on the Store (renderer/src/use/): the picker, the
// unlock and set-up sheets, the approve prompt, who is on this machine, the
// machine switch, and each screen card's bar. One field on the Store (use);
// everything else lives here.

type useDesk struct {
	picker  *pickerState
	unlock  *unlockSheetState
	grant   *grantSheetState
	prompt  promptState
	host    *remoteHostView
	sw      switchState
	cards   map[string]*cardDesk
	confirm *remoteActs // whose question is up (RemoteConfirmView)
	// What this device holds to reach a locked Mac (authStore().connectCode(), the vault).
	connectCode string
	vault       *unlockVault
}

func (s *Store) desk() (source.UseDesk, bool) {
	d, ok := s.src.(source.UseDesk)
	return d, ok
}

// useWhere is remote-acts.ts · remoteWhere: the Mac's own window is here.
func (s *Store) useWhere() string {
	if d, ok := s.desk(); ok && d.Away() {
		return "away"
	}
	return "here"
}

// useReach is unlock-reach.ts · unlockReach. This client is never the Mac's
// own page away from it: it reaches the Mac through the relay.
func (s *Store) useReach() string {
	if s.useWhere() == "here" || s.use.connectCode != "" {
		return "ready"
	}
	return "unpaired"
}

func (s *Store) useVault() *unlockVault {
	if s.use.vault == nil {
		s.use.vault = newUnlockVault()
	}
	return s.use.vault
}

// useCall runs a desk call off the UI thread and hands its answer back on it.
func (s *Store) useCall(do func(ctx context.Context) (json.RawMessage, error), then func(map[string]any, error)) {
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		raw, err := do(ctx)
		var m map[string]any
		if err == nil && len(raw) > 0 {
			json.Unmarshal(raw, &m)
		}
		s.update(func() { then(m, err) })
	}()
}

// refusalOf is an {ok:false, error} answer's words, or "".
func refusalOf(m map[string]any) string {
	if m == nil || m["ok"] != false {
		return ""
	}
	e, _ := m["error"].(string)
	return e
}

// accessOf is remote-acts.ts · accessOf: the state read as off the wire.
func accessOf(m map[string]any) (*source.RemoteState, map[string]any) {
	if m == nil {
		return nil, nil
	}
	st := parseRemoteState(m["state"])
	if st == nil {
		return nil, nil
	}
	c, _ := m["control"].(map[string]any)
	return st, c
}

// ---- remote-acts.ts · useRemoteActs: what a panel's buttons do

type remoteActs struct {
	busy    bool
	note    string
	pending *remoteAction
	state   *source.RemoteState
	check   func()               // reads the state again
	opened  func()               // away: a settings page opened
	other   func(a remoteAction) // the actions only its place can do
}

func (s *Store) remoteAct(a *remoteActs, action remoteAction) {
	if action.Confirm != nil {
		a.pending = &action
		s.use.confirm = a
		return
	}
	s.runAct(a, action)
}

func (s *Store) answerConfirm(a *remoteActs, yes bool) {
	action := a.pending
	a.pending = nil
	if s.use.confirm == a {
		s.use.confirm = nil
	}
	if yes && action != nil {
		s.runAct(a, *action)
	}
}

func (s *Store) runAct(a *remoteActs, action remoteAction) {
	d, ok := s.desk()
	a.note = ""
	switch action.ID {
	case "check-again":
		if a.check != nil {
			a.check()
		}
	case "unlock":
		s.openUnlockSheet(a.check)
	case "set-up-unlock":
		s.openGrantSheet(a.check)
	case "restart", "wake-display", "open-screen-settings", "open-accessibility-settings":
		if !ok {
			a.note = "This client cannot reach the Mac"
			return
		}
		a.busy = true
		s.useCall(func(ctx context.Context) (json.RawMessage, error) {
			switch action.ID {
			case "restart":
				return d.DeskRestart(ctx)
			case "wake-display":
				return d.DeskWake(ctx)
			case "open-screen-settings":
				return d.DeskSettings(ctx, "screen")
			}
			return d.DeskSettings(ctx, "accessibility")
		}, func(m map[string]any, err error) {
			a.busy = false
			switch {
			case err != nil:
				a.note = err.Error()
			case refusalOf(m) != "":
				a.note = refusalOf(m)
			case action.ID == "restart":
				a.note = "Restarting Cookrew…"
			case action.ID == "wake-display":
				a.note = "Waking the display…"
			case s.useWhere() == "away":
				a.note = "System Settings is open on the Mac for when you are there."
				if a.opened != nil {
					a.opened()
				}
			default:
				name := "Cookrew"
				if a.state != nil {
					name = a.state.Build.SettingsName
				}
				a.note = "Turn on " + name + " there, then Check again."
			}
		})
	default:
		if a.other != nil {
			a.other(action)
		}
	}
}

// ---- the picker (SourcePicker.tsx, source-picker-store.ts)

type pickerState struct {
	card          string // "" makes a new card; set, re-points that card
	remoteDesktop bool
	load          sourceLoad
	tab           string
	tabChosen     bool
	busy          bool
	err           string
	phone         bool
	asked         int
	acts          remoteActs
	unlockOffered bool
	thumbs        map[string]ui.ImageSource
}

// openSourcePicker is source-picker-store.ts · openSourcePicker.
func (s *Store) openSourcePicker(card string, remoteDesktop bool) {
	tab := "windows"
	if remoteDesktop {
		tab = "screens"
	}
	p := &pickerState{card: card, remoteDesktop: remoteDesktop, tab: tab, tabChosen: remoteDesktop, load: sourceLoad{Status: "loading"}}
	p.acts = remoteActs{check: func() { s.readSources(p) }, opened: func() { s.readSources(p) }}
	s.use.picker = p
	s.readSources(p)
}

func (s *Store) closeSourcePicker() { s.use.picker = nil }

// readSources reads the list once, and again on ↻: never on a timer, each read is a capture.
func (s *Store) readSources(p *pickerState) {
	p.asked++
	mine := p.asked
	p.load, p.err = sourceLoad{Status: "loading"}, ""
	d, ok := s.desk()
	if !ok {
		p.load = sourceLoad{Status: "failed", Error: "This client cannot list windows"}
		return
	}
	s.useCall(d.UseSources, func(m map[string]any, err error) {
		if mine != p.asked || s.use.picker != p {
			return
		}
		if err != nil {
			p.load = sourceLoad{Status: "failed", Error: err.Error()}
			return
		}
		list := parseSourceList(m)
		if list == nil {
			p.load = sourceLoad{Status: "failed", Error: "This client cannot list windows"}
			return
		}
		p.phone = p.remoteDesktop && p.card == "" && list.PhoneScreen
		if list.State == "ready" && !p.phone && p.tab == "phone" {
			p.tab = "windows"
		}
		if !p.tabChosen {
			p.tab = firstTab(list)
		}
		p.load = sourceLoad{Status: "ready", List: list}
		p.acts.state = list.Remote
		// Offer unlock once: Cancel comes back here, where it can be asked for again.
		if !p.unlockOffered {
			if a := autoUnlock(p.load, p.remoteDesktop, s.useWhere(), s.useReach()); a != nil {
				p.unlockOffered = true
				s.remoteAct(&p.acts, *a)
			}
		}
	})
}

// pickSource opens the pick as a card (or re-points the card asked for).
func (s *Store) pickSource(p *pickerState, src useSource) {
	if p.busy {
		return
	}
	if p.tab == "phone" {
		// The phone's viewport comes from the page this runs in (phone-screen.ts); there is none here.
		p.err = "This viewport cannot be used for a phone screen. You can still share the window at its current size."
		return
	}
	d, ok := s.desk()
	if !ok {
		p.err = "This client cannot open a window"
		return
	}
	pick := map[string]any{"source": src.ID}
	if p.card != "" {
		pick["card"] = p.card
	}
	p.busy, p.err = true, ""
	s.useCall(func(ctx context.Context) (json.RawMessage, error) { return d.OpenUseSource(ctx, pick) }, func(m map[string]any, err error) {
		p.busy = false
		if s.use.picker != p {
			return
		}
		switch {
		case err != nil:
			p.err = err.Error()
		case m != nil && m["ok"] == true:
			s.closeSourcePicker()
			if card, ok := m["card"].(map[string]any); ok {
				if id, _ := card["id"].(string); id != "" {
					s.openItem(id)
				}
			}
		case refusalOf(m) != "":
			p.err = refusalOf(m)
		default:
			p.err = "This client cannot open a window"
		}
	})
}

// ---- who is on this machine (RemoteHostBanner.tsx) and its switch (RemoteSwitch.tsx)

func (s *Store) startUse() {
	if h, ok := s.src.(source.HostDesk); ok {
		s.useCall(h.RemoteHost, func(m map[string]any, err error) {
			if err == nil && m != nil && m["rows"] != nil {
				s.applyHostView(m)
			}
		})
	}
}

func (s *Store) applyHostView(m map[string]any) {
	b, _ := json.Marshal(m)
	var hv remoteHostView
	if json.Unmarshal(b, &hv) == nil {
		s.use.host = &hv
	}
}

// applyUsePush takes the desk's pushes (use:remote-host; the console's unlock-grants).
func (s *Store) applyUsePush(c source.Change) {
	var m map[string]any
	if json.Unmarshal(c.Payload, &m) != nil {
		return
	}
	switch c.Kind {
	case source.RemoteHostChanged:
		s.applyHostView(m)
	case source.UnlockGrantsChanged:
		n, _ := m["waiting"].(float64)
		s.setGrantsWaiting(int(n))
	}
}

func (s *Store) stopRemote() {
	if h, ok := s.src.(source.HostDesk); ok {
		s.useCall(h.StopRemote, func(map[string]any, error) {})
	}
}

type switchState struct {
	read  bool
	facts map[string]any // RemoteControlFacts
	busy  bool
	err   string
}

// readSwitch is useRemoteSwitch's read: the machine's own window only (it alone has setRemoteSwitch).
func (s *Store) readSwitch() {
	_, settable := s.src.(source.RemoteControl)
	d, desk := s.desk()
	if !settable || !desk || d.Away() || s.use.sw.read {
		return
	}
	s.use.sw.read = true
	s.useCall(d.DeskAccess, func(m map[string]any, err error) {
		if _, c := accessOf(m); c != nil {
			s.use.sw.facts = c
		}
	})
}

func (s *Store) flipSwitch(on bool) {
	rc, ok := s.src.(source.RemoteControl)
	sw := &s.use.sw
	if !ok || sw.busy {
		return
	}
	sw.busy = true
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		err := rc.SetRemoteSwitch(ctx, on)
		s.update(func() {
			sw.busy = false
			if err != nil {
				// A refusal can still mean it moved: on for this run, and not saved.
				sw.err, sw.read = err.Error(), false
				s.readSwitch()
				return
			}
			sw.err = ""
			if sw.facts != nil {
				sw.facts["switchOn"] = on
			}
		})
	}()
}
