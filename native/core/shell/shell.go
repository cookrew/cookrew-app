// Package shell is the native app's side of what cookrewd's electron shim
// cannot do without a screen (src/main/daemon/electron-shim.ts · $shell:*):
// desktop notifications, the menu bar item (remote-tray.ts), focusing the
// window, and relaunching; and the system's words back to the daemon:
// cookrew:// links, a second launch, sleep and the screen lock, the window's
// focus. The Electron shell had these from Electron; here MyGo draws them
// (Native), and the owner link carries them.
package shell

import "sync/atomic"

// Native is what the desktop does with the daemon's asks (MyGo in main).
type Native interface {
	// Notify shows a notification; clicked and failed say what came of it.
	Notify(n Note, clicked func(), failed func(why string))
	CloseNotification(id string)
	// SetTray shows the menu bar item, or removes it (nil).
	SetTray(t *Tray)
	// Focus brings the window to the front.
	Focus()
}

// Note is a notification the daemon asked for.
type Note struct {
	ID, Title, Body string
	Silent          bool
}

// Tray is the menu bar item: its title, tooltip and rows; Choose runs row i.
type Tray struct {
	Title, ToolTip string
	Rows           []Row
	Choose         func(i int)
}

// Row is one of the tray menu's rows.
type Row struct {
	Label              string
	Separator, Enabled bool
}

// Bridge turns the daemon's $shell:* events into Native calls, and the
// system's into $shell:* sends.
type Bridge struct {
	Native Native
	// Send is the owner link's send (ownerlink.Link.Send).
	Send func(channel string, args ...any) error
	// Window is the owner link's window event (ownerlink.Link.Window).
	Window func(target, name string, args ...any) error

	relaunch atomic.Bool
}

// Event handles one of the daemon's events, reporting whether it was the shell's.
func (b *Bridge) Event(channel string, args []any) bool {
	name, ok := cutShell(channel)
	if !ok {
		return false
	}
	switch name {
	case "notify":
		m, _ := first(args).(map[string]any)
		n := Note{ID: str(m["id"]), Title: str(m["title"]), Body: str(m["body"]), Silent: m["silent"] == true}
		if n.ID == "" {
			return true
		}
		b.Native.Notify(n,
			func() { b.send("$shell:notification", n.ID, "click") },
			func(why string) { b.send("$shell:notification", n.ID, "failed", why) })
	case "notify-close":
		if id := str(first(args)); id != "" {
			b.Native.CloseNotification(id)
		}
	case "tray":
		m, ok := first(args).(map[string]any)
		if !ok {
			b.Native.SetTray(nil)
			return true
		}
		t := &Tray{Title: str(m["title"]), ToolTip: str(m["tooltip"]), Choose: func(i int) { b.send("$shell:tray-click", i) }}
		items, _ := m["items"].([]any)
		for _, it := range items {
			r, _ := it.(map[string]any)
			t.Rows = append(t.Rows, Row{Label: str(r["label"]), Separator: r["separator"] == true, Enabled: r["enabled"] == true})
		}
		b.Native.SetTray(t)
	case "focus":
		b.Native.Focus()
	case "relaunch":
		// Main quits right after: the app opens again once the daemon is gone (Relaunching).
		b.relaunch.Store(true)
	}
	return true
}

// Relaunching says the daemon asked to be started again (app.relaunch) before it went.
func (b *Bridge) Relaunching() bool { return b.relaunch.Load() }

// OpenURL hands a cookrew:// link to the daemon (Electron's app 'open-url').
func (b *Bridge) OpenURL(url string) { b.send("$shell:open-url", url) }

// SecondInstance tells the daemon another launch came, with its arguments (app 'second-instance').
func (b *Bridge) SecondInstance(argv []string) {
	a := make([]any, len(argv))
	for i, s := range argv {
		a[i] = s
	}
	b.send("$shell:second-instance", a)
}

// Power tells the daemon the system slept, woke, locked or unlocked (powerMonitor).
func (b *Bridge) Power(event string) { b.send("$shell:power", event) }

// Focused tells the daemon the window gained or lost the focus (the notifier stays quiet while it has it).
func (b *Bridge) Focused(on bool) {
	name := "blur"
	if on {
		name = "focus"
	}
	if b.Window != nil {
		b.Window("window", name, map[string]any{})
	}
}

func (b *Bridge) send(channel string, args ...any) {
	if b.Send != nil {
		b.Send(channel, args...)
	}
}

func cutShell(channel string) (string, bool) {
	const prefix = "$shell:"
	if len(channel) <= len(prefix) || channel[:len(prefix)] != prefix {
		return "", false
	}
	return channel[len(prefix):], true
}

func first(args []any) any {
	if len(args) == 0 {
		return nil
	}
	return args[0]
}

func str(v any) string {
	s, _ := v.(string)
	return s
}
