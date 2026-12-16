package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The check's remote-control rows (first-run/RemoteRows.tsx): the two macOS
// grants and the switch, each with its one button; a restart asks first
// (remote-access.ts · restartConfirm).

type remoteRows struct {
	access  *source.RemoteAccess
	read    bool
	busy    bool
	said    string
	confirm bool // the restart's question is up
}

const agentsStay = "Agents keep running: their terminals live outside Cookrew and reconnect when it is back. Asks in flight are cut off and marked interrupted."

func restartSentence(b source.RemoteBuild) string {
	switch b.Agents {
	case "stop":
		return "This build runs agents inside Cookrew, so restarting stops them."
	case "keep-not-served":
		return agentsStay + " Served sessions run inside Cookrew, so they end."
	}
	return agentsStay
}

// remoteGrant is RemoteRows.tsx · remoteSteps for the screen: on, off or restart.
func remoteGrant(a *source.RemoteAccess) string {
	id := a.State.ID
	if id == "locked" && a.State.Then != nil {
		id = *a.State.Then
	}
	switch id {
	case "needs-screen-recording":
		return "off"
	case "needs-restart":
		return "restart"
	}
	return "on"
}

func (s *Store) readRemote() {
	rc, ok := s.src.(source.RemoteControl)
	if !ok {
		return
	}
	if s.remote == nil {
		s.remote = &remoteRows{}
	}
	r := s.remote
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		a, err := rc.RemoteAccess(ctx)
		s.update(func() {
			r.read = true
			if err == nil {
				r.access = a
			}
		})
	}()
}

func (s *Store) remoteDo(note string, do func(context.Context, source.RemoteControl) error) {
	r := s.remote
	rc, ok := s.src.(source.RemoteControl)
	if !ok || r.busy {
		return
	}
	r.busy, r.said = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		err := do(ctx, rc)
		s.update(func() {
			r.busy = false
			if err != nil {
				r.said = err.Error()
			} else {
				r.said = note
			}
			s.readRemote()
		})
	}()
}

func (s *Store) remoteRowsView(c *ui.Context, k Ink, w float32) {
	r := s.remote
	if r == nil || r.access == nil || !r.access.Control.Available || r.access.State.Platform != "darwin" {
		return
	}
	a := r.access
	name := a.State.Build.SettingsName
	ui.Row(c).Width(w).Gap(8).Margin(22, 0, 6, 0).AlignItems(ui.Center).Children(func() {
		ui.Text(c, "Use this computer from your phone?").Font(Mono).FontSize(13).FontWeight(600).LineHeight(1.4).TextColor(k.Ink)
		ui.Text(c, "Optional").Font(Sans).FontSize(10.5).TextColor(k.Muted)
	})
	ui.Text(c, "See this screen from your own phone, from any network. Turn on remote control if you also want paired devices and agents to click and type here.").
		Font(Sans).FontSize(12).LineHeight(1.45).TextColor(k.Muted).Wrap().Width(w).Margin(0, 0, 10, 0)
	row := func(title, does, grant, note, press string, run func()) {
		ui.Row(c).Width(w).Padding(9, 0).Gap(12).AlignItems(ui.Center).Children(func() {
			dot := ui.Box(c).Size(8, 8).Radius(k.R(4))
			if grant == "on" {
				dot.Background(ui.Hex("#3c8a5c"))
			} else {
				dot.Border(1.5, k.Muted)
			}
			ui.Column(c).Grow(1).MinWidth(0).Gap(2).Children(func() {
				ui.Text(c, title).Font(Sans).FontSize(13.5).FontWeight(600).TextColor(k.Ink)
				ui.Text(c, does).Font(Sans).FontSize(11.5).TextColor(k.Muted).Wrap().Width(w - 260)
				if note != "" {
					ui.Text(c, note).Font(Sans).FontSize(11.5).TextColor(k.Ink).Wrap().Width(w - 260)
				}
			})
			ui.Text(c, map[string]string{"on": "On", "off": "Off", "restart": "Restart needed"}[grant]).Font(Sans).FontSize(11.5).TextColor(k.Muted).NoWrap()
			if press != "" {
				b := ui.Box(c).Height(32).Padding(0, 12).Radius(k.R(999)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).
					Label(press + ": " + title).Children(func() { ui.Text(c, press).Font(Sans).FontSize(12).TextColor(k.Ink).NoWrap() })
				if r.busy {
					b.Opacity(0.5)
				} else {
					tapFeel(b.OnClick(run), k.Ink, k.R(999))
				}
			}
		})
		ui.Box(c).Width(w).Height(1).Background(k.Hair2)
	}
	stale := "Turn on " + name + " in System Settings. Already on there? Select it, press −, and add it again."
	ui.Box(c).Width(w).Height(1).Background(k.Hair2)
	open := func(pane string) func() {
		return func() {
			s.remoteDo("Turn on "+name+" there, then Check again.", func(ctx context.Context, rc source.RemoteControl) error {
				return rc.OpenScreenSettings(ctx, pane)
			})
		}
	}
	screen, note, press, run := remoteGrant(a), "", "", func() {}
	switch {
	case screen == "off":
		note, press, run = stale, "Allow", open("screen")
	case screen == "restart" && a.State.Build.Restart == "self":
		press, run = "Restart Cookrew", func() { r.confirm = true }
	}
	row("Screen & System Audio Recording", "Lets your phone see this screen.", screen, note, press, run)
	acc, note, press := "on", "", ""
	if !a.Control.Accessibility {
		acc, note, press = "off", stale, "Allow"
	}
	row("Accessibility", "Lets your phone click and type here.", acc, note, press, open("accessibility"))
	on, label := "off", "Turn on"
	if a.Control.SwitchOn {
		on, label = "on", "Turn off"
	}
	row("Allow remote desktop", "Your paired devices can unlock this computer with its password and take control, and agents can click and type here. It stays on after a restart until you turn it off, and keeps this computer awake while its lid is open.",
		on, "", label, func() {
			want := !a.Control.SwitchOn
			s.remoteDo("", func(ctx context.Context, rc source.RemoteControl) error { return rc.SetRemoteSwitch(ctx, want) })
		})
	if r.said != "" {
		ui.Text(c, r.said).Font(Sans).FontSize(12).TextColor(k.Muted).Wrap().Width(w).Margin(8, 0, 0, 0)
	}
}

// restartAsk is RemotePanel.tsx · RemoteConfirmView for the restart.
func (s *Store) restartAsk(c *ui.Context, k Ink, w, h float32) {
	r := s.remote
	no := func() { r.confirm = false }
	if c.Shortcut(0, ui.KeyEscape) {
		no()
		return
	}
	sw := min(float32(380), w-40)
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(107).Background(ui.RGB(0, 0, 0).Alpha(.55)).OnClick(no).Children(func() {
		ui.Column(c).Width(sw).Padding(20, 22).Gap(10).Background(k.Card).Radius(k.R(12)).Shadow(0, 14, 36, 0, k.shadow(k.Shadow)).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label("Restart Cookrew?").Children(func() {
			ui.Text(c, "Restart Cookrew?").Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink)
			ui.Text(c, restartSentence(r.access.State.Build)).Font(Sans).FontSize(12.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(sw - 44)
			ui.Row(c).Gap(8).Justify(ui.End).Width(sw - 44).Children(func() {
				frButton(c, k, "Cancel", false, false, no)
				frButton(c, k, "Restart Cookrew", true, false, func() {
					r.confirm = false
					s.remoteDo("Restarting Cookrew…", func(ctx context.Context, rc source.RemoteControl) error { return rc.RemoteRestart(ctx) })
				})
			})
		})
	})
}
