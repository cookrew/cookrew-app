package app

import (
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// THE PHONE APP HAS NO DEVICES SCREEN (owner 12-18: its functions and settings moved to the
// Active screen): it opens straight into the machine last used (else the first
// one that answers); the dock under the bar switches machines and workspaces (agents_dock.go),
// and the account's menu is the bar's avatar, merged with ⋯ (p6_header_phone.go, more_menu.go).
// The old page is left only for when no machine can be opened: it says why.

// PageFullscreen is the page's full screen (fullscreen.ts), nil where there is none.
type PageFullscreen interface {
	Offered() bool
	On() bool
	Toggle()
}

// ConsoleAccount is the phone app's own account, as a machine's store reaches it.
type ConsoleAccount struct {
	Username    func() string
	AccountPage func()
	SignOut     func()
	Pair        func()
	// Push draws the notifications' rows (the console's PushMenuItem).
	Push func(c *ui.Context, k Ink, s *Store)
	// Version draws the phone app's own version and its update (phone_update.go); nil in a browser.
	Version func(c *ui.Context, k Ink, s *Store)
	// Newer says a newer phone app is out: the avatar's dot.
	Newer func() bool
	// Opened is the menu opening: what it shows is read again.
	Opened func()
}

const (
	phoneLastMachineKey = "cookrew.phone.lastMachine"
	// phoneAutoRetry: a machine the app opened by itself and that sent it back is not
	// opened by itself again for this long (no loop of open, refused, open).
	phoneAutoRetry = 2 * time.Minute
)

// phonePickMachine is the machine the phone app opens by itself: the one last used when it
// can be entered, else the first live one, else the first still being read. "" for none.
func phonePickMachine(machines []console.ConsoleMachine, last string, skip func(id string) bool) string {
	ok := func(m console.ConsoleMachine) bool {
		return (m.Standing == "live" || m.Standing == "reading") && !skip(m.Row.ID)
	}
	for _, m := range machines {
		if m.Row.ID == last && ok(m) {
			return m.Row.ID
		}
	}
	for _, want := range []string{"live", "reading"} {
		for _, m := range machines {
			if m.Standing == want && ok(m) {
				return m.Row.ID
			}
		}
	}
	return ""
}

// phoneHome is the phone app at its Devices level: it goes into a machine, or says it is
// finding one. False when the old page has to stand (nothing to open, the gate, a notice).
func (a *ConsoleApp) phoneHome(c *ui.Context, k Ink, view console.View, notice string) bool {
	// NO DEVICES LEVEL ON ANY CONSOLE (owner 2026-12-19): every console, wide or phone, goes into
	// a machine; its dock switches machines, and what Devices held lives there (agents_dock.go).
	if view.SelectedSandbox != "" {
		return false
	}
	if view.Kind == "entering" || view.Kind == "machine" {
		// On its way in (a machine view whose store is not made yet is too).
		a.phoneOpening(c, k, "Opening "+a.machineName(view.Machine)+"…")
		return true
	}
	if view.Kind != "devices" || notice != "" || view.Wants != "" || a.devices.teams.device != nil {
		return false
	}
	gate := a.C.Gate.Get()
	list := a.C.Devices.Get()
	if gate.Status == "closed" || list.Status == "failed" {
		return false
	}
	if gate.Status != "open" || list.Status != "ready" {
		a.phoneOpening(c, k, "Finding your machines…")
		return true
	}
	last, _ := a.C.Kept.Get(phoneLastMachineKey)
	now := time.Now()
	id := phonePickMachine(list.Machines, last, func(id string) bool {
		at, tried := a.autoTried[id]
		return tried && now.Sub(at) < phoneAutoRetry
	})
	if id == "" {
		return false
	}
	if a.autoTried == nil {
		a.autoTried = map[string]time.Time{}
	}
	a.autoTried[id] = now
	go a.update(func() { a.C.Runtime.Open(id, "", "", "") })
	a.phoneOpening(c, k, "Opening "+a.machineName(id)+"…")
	return true
}

// machineName is a machine of the account by its id, or "your machine".
func (a *ConsoleApp) machineName(id string) string {
	for _, m := range a.C.Devices.Get().Machines {
		if m.Row.ID == id && m.Row.Name != "" {
			return m.Row.Name
		}
	}
	return "your machine"
}

// phoneOpening is the screen while a machine opens: the paper, the mark, one line.
func (a *ConsoleApp) phoneOpening(c *ui.Context, k Ink, words string) {
	ui.Column(c).Fill().Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Gap(14).Label(words).Children(func() {
		brandSymbol(c, 28)
		ui.Text(c, words).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.InkSoft).NoWrap()
	})
}

// phoneAccount is the account as the machine's bar wears it.
func (a *ConsoleApp) phoneAccount() *ConsoleAccount {
	acct := &ConsoleAccount{
		Username:    func() string { return a.C.Session.Get().Username },
		AccountPage: func() { a.C.Visit(a.C.Config.AccountPage()) },
		SignOut:     func() { go a.C.Runtime.SignOut(a.ctx) },
		Pair:        a.openPair,
		Push:        a.m17PushMenu,
		Opened: func() {
			a.push.open = false
			a.m17PushOpening()
			a.phoneUpdateLook(phoneUpdateMenuEvery)
		},
	}
	if a.PhoneUpdater != nil {
		acct.Version, acct.Newer = a.phoneUpdateMenu, a.phoneUpdateOut
	}
	return acct
}

// phoneMoreMachines are the account's machines but the one in scope, for its dock.
func (a *ConsoleApp) phoneMoreMachines() []Machine {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]Machine, 0, len(a.devices.Machines))
	for _, m := range a.devices.Machines {
		if m.ID != a.inScope {
			out = append(out, m)
		}
	}
	return out
}

// wirePhone hands a machine's store what the phone app's Devices screen held.
func (a *ConsoleApp) wirePhone(st *Store, id string) {
	// The account is the bar's avatar on every console, wide or phone: one button for the
	// account and ⋯ (owner 2026-12-19: keep the avatar, as on the phone).
	st.ConsoleAccount = a.phoneAccount()
	// Full screen, which the Devices level's ⋯ held, is the machine's menu's now; an artifact's
	// full screen takes the page there too (art_full.go · pageWindowFull).
	st.PageFullscreen = a.Fullscreen
	st.WinFull = pageWindowFull(a.Fullscreen)
	_ = a.C.Kept.Set(phoneLastMachineKey, id)
	st.MoreMachines = a.phoneMoreMachines
	st.OpenMachineAt = func(other, workspace string) { a.C.Runtime.Open(other, workspace, "", "") }
}

// consoleAvatar is the phone app's bar: the account's avatar where ⋯ was, and its press
// opens the one menu (the account's rows over ⋯'s).
func (s *Store) consoleAvatar(c *ui.Context, k Ink, right, top float32) {
	acct := s.ConsoleAccount
	name := acct.Username()
	ring := k.Rule
	if s.moreOpen {
		ring = k.Ink
	}
	tapFeel(ui.Box(c.Key("phone-avatar")).Absolute().Right(right).Top(top).Size(30, 28).AlignItems(ui.Center).Justify(ui.Center).
		Label("Account @"+name+" and menu").OnClick(s.toggleMore), k.Ink, k.R(14)).Children(func() {
		ui.Box(c).Size(26, 26).Radius(k.R(13)).Background(k.Gold).Border(1.5, ring).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, consoleInitials(name)).Font(Mono).FontSize(9.5).FontWeight(600).TextColor(k.OnGold).NoWrap()
		})
		s.moreUpdateDot(c, k)
	})
}

// toggleMore is ⋯'s press (or the avatar's that stands for it).
func (s *Store) toggleMore() {
	switch {
	case s.wall != nil:
		s.closeWorkspaceWall()
	case s.moreOpen:
		s.moreOpen = false
	default:
		s.openMore()
		if s.ConsoleAccount != nil && s.ConsoleAccount.Opened != nil {
			s.ConsoleAccount.Opened()
		}
	}
}

// consoleAccountRows head the menu in the phone app: who, the account's page, notifications,
// pairing a computer, signing out; a rule, then ⋯'s own rows.
func (s *Store) consoleAccountRows(c *ui.Context, k Ink) {
	acct := s.ConsoleAccount
	if acct == nil {
		return
	}
	shut := func(do func()) func() {
		return func() {
			s.moreOpen = false
			do()
		}
	}
	ui.Row(c).FillWidth().Padding(7, 8, 6, 8).Gap(9).AlignItems(ui.Center).Children(func() {
		ui.Box(c).Size(20, 20).Radius(k.R(10)).Background(k.Gold).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, consoleInitials(acct.Username())).Font(Mono).FontSize(8).FontWeight(600).TextColor(k.OnGold).NoWrap()
		})
		ui.Text(c, "@"+acct.Username()).Font(k.face()).FontSize(14).TextColor(k.InkSoft).SingleLine()
	})
	s.moreItem(c, k, "lock", "Account & security", false, true, shut(acct.AccountPage), nil)
	s.moreItem(c, k, "mobile", "Pair this device", false, true, shut(acct.Pair), nil)
	acct.Push(c, k, s)
	if acct.Version != nil {
		acct.Version(c, k, s)
	}
	s.moreItem(c, k, "arrow-right", "Sign out", false, true, shut(acct.SignOut), nil)
	ui.Box(c).FillWidth().Height(1).Background(k.Rule).Margin(4, 0, 4, 0)
}

// dockTitlePress is the phone bar's title (its 🖥 and its workspace): the dock opens
// under the bar, and a press again puts it away (owner 12-18: no Close, the title toggles it).
func (s *Store) dockTitlePress() {
	d := &s.dockOwner().adock
	if agentsDockOn && d.open && s.stop == StopAgents && s.full == "" && s.item == "" {
		s.dockDismiss()
		return
	}
	s.goStop(StopDevices)
}

// dockDismiss puts the opened dock away; a room page that is still sending stays.
func (s *Store) dockDismiss() {
	o := s.dockOwner()
	d := &o.adock
	if o.pairCodeStands() {
		return // the code is being typed elsewhere: only the page's own ‹ and Cancel end it
	}
	if d.room != nil {
		o.closeRoom()
		if d.room != nil {
			return // what it sent is on its way
		}
	}
	d.open, d.hot = false, false
}

// dockMachines is every machine the dock lists: the store's own, then those only
// the phone app's console knows.
func (s *Store) dockMachines() []*Machine {
	out := make([]*Machine, 0, len(s.Machines))
	seen := map[string]bool{}
	for i := range s.Machines {
		out = append(out, &s.Machines[i])
		seen[s.Machines[i].ID] = true
	}
	if s.MoreMachines == nil {
		return out
	}
	for _, m := range s.MoreMachines() {
		if !seen[m.ID] {
			m := m
			out = append(out, &m)
		}
	}
	return out
}

// dockPairAct is a machine's Pair, where the machine asks the phone app to pair first.
func (s *Store) dockPairAct(c *ui.Context, k Ink, m *Machine) {
	if s.ConsoleAccount == nil || s.ConsoleAccount.Pair == nil || m.Said != console.SealedOnlyTile {
		return
	}
	pair := s.ConsoleAccount.Pair
	dockSmallButton(c, k, "Pair", "dock-pair-"+m.ID, false, func() {
		s.dockDismiss()
		pair()
	})
}
