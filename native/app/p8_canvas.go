package app

import (
	"github.com/egoist/mygo/ui"
)

// THE DEVICE TILES (DeviceTiles.tsx) that the machine's dock and its devices stop draw: an order
// on its way, its Remove, the line over them, the new device's tile and door. The console's
// Devices level that drew them as a canvas of its own is gone (owner 2026-12-19): a console goes
// into a machine, and its dock is where the machines, the orders and New device stand.

// pendingTile is DeviceTiles.tsx · PendingSandboxTile (device-tiles.css · .cr-device-tile-order):
// a frame-sized tile, 22 px mono in the row's units, its icon, name, state, the
// machine's sentence when it failed, and Dismiss or Remove.
func (s *Store) pendingTile(c *ui.Context, k Ink, p *sandboxPanel, o sandboxOrder, K cam, fw, fh float64) ui.Element {
	em := func(v float64) float32 { return K.L(22 * v) }
	id := o.ID
	return ui.Column(c).Size(K.L(fw), K.L(fh)).Radius(k.R(K.L(12))).Border(K.L(2), k.Rule).Background(k.Paper).
		Padding(K.L(12), K.L(14), K.L(14), K.L(14)).Gap(em(0.45)).AlignItems(ui.Center).Justify(ui.Center).Key("dc-order-" + id).Children(func() {
		k.CrGlyph(c, "remote-desktop", k.Ink, em(1.1))
		ui.Text(c, shownOr(o.Name, "Cloud sandbox")).Font(Mono).FontSize(em(1)).FontWeight(700).TextColor(k.Ink).TextAlign(ui.Center).Wrap()
		ui.Text(c, orderStateWords(o.State)).Font(Mono).FontSize(em(1)).TextColor(k.Ink).Label(orderStateWords(o.State))
		if e := shownSentence(o.Error); e != "" {
			ui.Text(c, "“"+e+"”").Font(Mono).FontSize(em(0.72)).TextColor(k.Ink).TextAlign(ui.Center).Wrap()
		}
		button := func(label string, disabled bool, click func()) {
			b := ui.Box(c).Padding(em(0.25), em(0.6)).Border(K.L(1), k.Ink).Radius(k.R(K.L(5))).Justify(ui.Center).
				Key("dc-order-act-" + id).Label(label).Children(func() {
				ui.Text(c, label).Font(Mono).FontSize(em(1)).TextColor(k.Ink).NoWrap()
			})
			if disabled {
				b.Opacity(0.55).Disabled(true)
			} else {
				tapFeel(b.OnClick(click), k.Ink, k.R(K.L(5)))
			}
		}
		if o.State == "failed" {
			button("Dismiss", false, func() { p.dismissed = append(p.dismissed, id) })
			return
		}
		label, removing := sandboxRemoveWords(p, o)
		button(label, p.busy != "" || removing || o.State == "ending", func() { s.endSandbox(p, id) })
	})
}

// sandboxRemoveWords is SandboxOrderAction's word: Remove, Removing… while it is sent, then the order's Ending.
func sandboxRemoveWords(p *sandboxPanel, o sandboxOrder) (string, bool) {
	removing := removingOf(p.busy, o.ID)
	switch {
	case removing:
		return sandboxWords("removing"), true
	case o.State == "ending":
		return orderStateWords("ending"), false
	}
	return sandboxWords("remove"), false
}

// sandboxRemove is SandboxOrderAction under a machine's name (device-tiles.css · .zv-machine-label .cr-sandbox-remove).
func (s *Store) sandboxRemove(c *ui.Context, k Ink, p *sandboxPanel, o sandboxOrder, K cam) ui.Element {
	label, removing := sandboxRemoveWords(p, o)
	id := o.ID
	L := K.L
	if s.p6.phoneCaption && K.S < 14.0/18 {
		// Readable on a phone, as the caption over it is (machineCaption · phoneCaption).
		L = func(v float64) float32 { return float32(v * 14.0 / 18) }
	}
	b := ui.Box(c).Padding(L(2), L(8)).Background(k.Card).Border(L(1), k.Hair2).Radius(k.R(L(5))).Justify(ui.Center).
		Key("dc-remove-" + id).Label(label).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(L(11)).TextColor(k.InkSoft).NoWrap()
	})
	if p.busy != "" || removing || o.State == "ending" {
		b.Opacity(0.55).Disabled(true)
	} else {
		tapFeel(b.OnClick(func() { s.endSandbox(p, id) }), k.Ink, k.R(L(5)))
	}
	return b
}

// sandboxLine is SandboxPanelLine (device-tiles.css · .zv-sandbox-problem): a refusal first, then a
// slow end, then what a Remove did; over the canvas, 16 down, centred.
func (s *Store) sandboxLine(c *ui.Context, k Ink, p *sandboxPanel) {
	line := p.problem
	if line == "" {
		line = p.slow
	}
	if line == "" {
		line = p.notice
	}
	if line == "" {
		steadyGap(c)
		return
	}
	ui.Row(c).Absolute().Top(16).Left(0).Right(0).Justify(ui.Center).ZIndex(12).PassThrough().Children(func() {
		ui.Box(c).MaxWidth(320).Padding(6, 10).Background(k.Card).Border(1, k.Rule).Radius(k.R(6)).Label(line).Children(func() {
			ui.Text(c, line).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.Ink).Wrap()
		})
	})
}

// newDeviceTile is DeviceTiles.tsx · NewDeviceTile (device-tiles.css · .cr-device-tile-add): a
// frame-sized dashed tile, 22 px mono in the row's units.
func (s *Store) newDeviceTile(c *ui.Context, k Ink, K cam, fw, fh float64, enabled bool) ui.Element {
	tile := ui.Row(c).Size(K.L(fw), K.L(fh)).Radius(k.R(K.L(12))).Border(K.L(2), k.Rule).Background(k.Paper).
		BorderStyle(ui.BorderDashed).AlignItems(ui.Center).Justify(ui.Center).Gap(K.L(22 * 0.4)).Key("dc-new-device").Label("New device").Children(func() {
		ui.Text(c, "＋").Font(Mono).FontSize(K.L(22)).TextColor(k.Ink).NoWrap()
		ui.Text(c, "New device").Font(Mono).FontSize(K.L(22)).TextColor(k.Ink).NoWrap()
	})
	if enabled {
		tapFeel(tile.OnClick(s.openNewDevice), k.Ink, k.R(K.L(12)))
	}
	return tile
}

// deviceDoor is the door to a new device, top left (zoom.css · .zv-new-workspace).
func (s *Store) deviceDoor(c *ui.Context, k Ink, enabled bool) {
	door := ui.Row(c).Absolute().Left(12).Top(12).Height(32).Padding(4, 12).Gap(6).AlignItems(ui.Center).Radius(k.R(999)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).ZIndex(44).
		Key("dc-new-door").Label("New device").Children(func() {
		// MyGo sets the mono line 1px lower than Chrome: the words give it back.
		ui.Text(c, "＋").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap().Margin(-1, 0, 1, 0)
		ui.Text(c, "New device").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap().Margin(-1, 0, 1, 0)
	})
	if enabled {
		tapFeel(door.OnClick(s.openNewDevice), k.Ink, k.R(999))
	} else {
		door.Opacity(0.55)
	}
}

// deviceExtras is ZoomView.tsx · useDesktopDeviceTiles: with a way to make a device here, the
// orders on their way that are no machine yet and the new device's tile stand in the machines'
// row (layoutOf(otherMachines + extras)); without one, none. A machine the phone app's console
// knows (MoreMachines) is one too: its order is no row of its own.
func (s *Store) deviceExtras() (p *sandboxPanel, pending []sandboxOrder, n int) {
	p, _ = s.sandboxes()
	if p == nil {
		return nil, nil, 0
	}
	var ids []string
	for _, m := range s.dockMachines() {
		ids = append(ids, m.ID)
	}
	pending = pendingSandboxes(p.orders, p.dismissed, ids)
	return p, pending, len(pending) + 1
}
