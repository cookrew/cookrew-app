package app

import (
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// new-thing/: NewSheet.tsx (a sheet that makes one thing from one of its
// sources), NewDeviceSheet.tsx (a cloud sandbox, a computer, a phone),
// DeviceTiles.tsx (orders on their way, and New device) and
// DesktopDeviceCreation.tsx (where the device stop gets them).

type newDeviceSheet struct {
	choice string // "" until a source is picked
	task   string
}

// newSheetView is NewSheet.tsx: a heading, fields, the FROM list, what the
// choice does, a refusal, CANCEL and the choice's primary.
func newSheetView(c *ui.Context, k Ink, inner float32, title string, fields func(), sources []newSource, selected, problem string, busy bool,
	onSelect func(string), onCancel, onPrimary func()) {
	const file = "new-thing/NewSheet.tsx"
	var choice *newSource
	for i := range sources {
		if sources[i].ID == selected {
			choice = &sources[i]
		}
	}
	ui.Text(c, Caps(title)).Font(Mono).FontSize(11).FontWeight(700).LetterSpacing(1.2).TextColor(k.Ink)
	if fields != nil {
		fields()
	}
	if len(sources) > 0 {
		sheetLabel(c, k, tsw(file, "FROM"))
		for _, src := range sources {
			id, on := src.ID, src.ID == selected
			row := ui.Row(c).FillWidth().Gap(10).Padding(7, 9).AlignItems(ui.Center).Radius(3).Border(1, map[bool]ui.Color{true: k.Ink, false: k.Hair2}[on]).
				Background(map[bool]ui.Color{true: k.GoldSoft, false: k.Paper}[on]).Key("source-" + id).Label(src.Name).Disabled(busy).OnClick(func() { onSelect(id) })
			row.Children(func() {
				if src.Icon != "" {
					CrGlyph(c, src.Icon, k.Ink, 16)
				}
				ui.Text(c, src.Name).Font(Sans).FontSize(13).FontWeight(600).TextColor(k.Ink)
				ui.Spacer(c)
				if src.Meta != "" {
					ui.Text(c, src.Meta).Font(Mono).FontSize(10).TextColor(k.Muted).SingleLine()
				}
			})
		}
	}
	if choice != nil && choice.Consequence != "" {
		sheetLine(c, k, choice.Consequence, inner, k.InkSoft)
	}
	reason := problem
	if reason == "" && choice != nil {
		reason = choice.Refusal
	}
	if reason != "" {
		sheetLine(c, k, reason, inner, k.Wait)
	}
	primary := tsw(file, "CREATE")
	if choice != nil && choice.Primary != "" {
		primary = choice.Primary
	}
	ui.Row(c).FillWidth().Gap(6).Children(func() {
		workspaceSheetButton(c, k, tsw(file, "CANCEL"), false, busy, onCancel)
		workspaceSheetButton(c, k, primary, true, busy || (choice != nil && choice.Refusal != ""), onPrimary).Grow(1)
	})
}

func (s *Store) openNewDevice() {
	s.moreOpen = false
	s.teams.device = &newDeviceSheet{}
	if p, _ := s.sandboxes(); p != nil {
		p.problem = ""
		if s.account.status.Username != "" {
			s.loadSandboxProviders(p)
		}
	}
}

func (s *Store) newDeviceView(c *ui.Context, k Ink, w, h float32) {
	d := s.teams.device
	p, _ := s.sandboxes()
	if p == nil {
		p = &sandboxPanel{loadedOffers: true}
	}
	username := s.account.status.Username
	surface := "desktop"
	if _, remote := s.src.(*source.Remote); remote || s.OnConsole {
		surface = "console"
	}
	offer := pickOffer(offeredProviders(p.providers))
	loading := username != "" && !p.loadedOffers
	selected := d.choice
	if selected == "" {
		selected = "computer"
		if (offer != nil && offer.Online) || loading {
			selected = "cloud"
		}
	}
	_, watch := s.watchSource()
	sources := deviceSources(deviceSourceOptions{Surface: surface, Username: username, Watch: watch && surface == "desktop"}, offer, p.offersProblem, loading)
	var chosen *newSource
	for i := range sources {
		if sources[i].ID == selected {
			chosen = &sources[i]
		}
	}
	busy := p.busy != ""
	closeIt := func() {
		if !busy {
			s.teams.device = nil
		}
	}
	submit := func() {
		if busy || (chosen != nil && chosen.Refusal != "") {
			return
		}
		switch {
		case selected == "cloud" && offer != nil:
			s.orderSandbox(p, offer.DeviceID, d.task, func() {
				if s.teams.device == d {
					s.teams.device = nil
				}
			})
		case selected == "computer":
			s.teams.device = nil
			if surface == "desktop" {
				s.openAccountTab(tabDevices)
			}
		case selected == "phone":
			s.teams.device = nil
			if surface == "desktop" {
				s.openPairing()
			}
		case selected == "watch":
			s.teams.device = nil
			s.openWatchPair(true)
		}
	}
	sheetShell(c, k, w, h, 440, "New device", closeIt, func(inner float32) {
		var fields func()
		if selected == "cloud" {
			fields = func() {
				task := mkt("SANDBOX_ORDER_WORDS.task")
				if sheetInput(c, k, "sandbox-task", task, task, &d.task).FillWidth().Submitted() {
					submit()
				}
				if u := []rune(d.task); len(u) > firstTaskMax {
					d.task = string(u[:firstTaskMax])
				}
			}
		}
		newSheetView(c, k, inner, "New device", fields, sources, selected, p.problem, busy, func(id string) {
			d.choice = id
			p.problem = ""
		}, closeIt, submit)
	})
}

// deviceTiles is DeviceTiles.tsx at the device stop: the orders on their way
// (each with Remove or Dismiss), New device, and the panel's one line.
func (s *Store) deviceTiles(c *ui.Context, k Ink) {
	p, _ := s.sandboxes()
	// No way to make a device here, no door (DesktopDeviceCreation.tsx: the
	// context is null where the bridge has no sandboxes, and ZoomView draws the
	// door only with its open).
	if p == nil {
		return
	}
	var ids []string
	for _, m := range s.Machines {
		ids = append(ids, m.ID)
	}
	ui.Column(c).Absolute().Left(12).Top(12).Width(260).Gap(6).Children(func() {
		ui.Row(c).Height(32).Padding(0, 14).Gap(8).AlignItems(ui.Center).Radius(999).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
			Label(tsw("new-thing/DeviceTiles.tsx", "New device")).OnClick(s.openNewDevice).Children(func() {
			ui.Text(c, "＋").Font(Mono).FontSize(12).TextColor(k.Ink)
			ui.Text(c, "New device").Font(Mono).FontSize(12).TextColor(k.Ink)
		})
		s.watchSandboxes()
		for _, o := range pendingSandboxes(p.orders, p.dismissed, ids) {
			s.sandboxTile(c, k, p, o)
		}
		line := p.problem
		if line == "" {
			line = p.slow
		}
		if line == "" {
			line = p.notice
		}
		if line != "" {
			ui.Text(c, line).Font(Sans).FontSize(12).TextColor(map[bool]ui.Color{true: k.Wait, false: k.InkSoft}[p.problem != ""]).Wrap().Width(260)
		}
	})
}

func (s *Store) sandboxTile(c *ui.Context, k Ink, p *sandboxPanel, o sandboxOrder) {
	id := o.ID
	ui.Column(c).FillWidth().Gap(4).Padding(8).Background(k.Card).Border(1, k.Rule).Radius(4).Key("order-" + id).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			CrGlyph(c, "remote-desktop", k.Ink, 14)
			ui.Text(c, shownOr(o.Name, "Cloud sandbox")).Font(Sans).FontSize(13).FontWeight(600).TextColor(k.Ink).Grow(1).SingleLine()
		})
		ui.Text(c, orderStateWords(o.State)).Font(Mono).FontSize(10).TextColor(k.Muted)
		if e := shownSentence(o.Error); e != "" {
			ui.Text(c, "“"+e+"”").Font(Sans).FontSize(11).Italic().TextColor(k.InkSoft).Wrap().Width(240)
		}
		if o.State == "failed" {
			workspaceSheetButton(c, k, "Dismiss", false, false, func() { p.dismissed = append(p.dismissed, id) })
			return
		}
		removing := removingOf(p.busy, id)
		label := sandboxWords("remove")
		switch {
		case removing:
			label = sandboxWords("removing")
		case o.State == "ending":
			label = orderStateWords("ending")
		}
		workspaceSheetButton(c, k, label, false, p.busy != "" || removing || o.State == "ending", func() { s.endSandbox(p, id) })
	})
}
