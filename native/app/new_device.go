package app

import (
	"math"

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

// newSheetView is NewSheet.tsx (new-sheet.css): its heading, fields, the FROM
// grid of two columns of cards (icon, name, meta; the chosen one amber with the
// deep amber's double edge, as p7TemplateGrid draws a template's), what the
// choice does, a refusal, CANCEL and the choice's primary in an auto/1fr foot.
func newSheetView(c *ui.Context, k Ink, inner float32, title string, fields func(), sources []newSource, selected, problem string, busy bool,
	onSelect func(string), onCancel, onPrimary func()) {
	const file = "new-thing/NewSheet.tsx"
	var choice *newSource
	for i := range sources {
		if sources[i].ID == selected {
			choice = &sources[i]
		}
	}
	ui.Text(c, Caps(title)).Font(Mono).FontSize(11).LetterSpacing(1.1).LineHeight(14.0 / 11).TextColor(k.Ink)
	if fields != nil {
		fields()
	}
	if len(sources) > 0 {
		cell := (inner - 6) / 2
		card := func(src newSource) {
			id, on := src.ID, src.ID == selected
			bg, edge, col := k.Paper, float32(1), k.Hair2
			if on {
				bg, edge, col = k.GoldSoft, 2, k.SealText
			}
			ui.Column(c).Width(cell).Padding(9).Gap(4).Radius(5).Background(bg).InsetShadow(0, 0, 0, edge, col).
				Key("source-" + id).Label(src.Name).Disabled(busy).OnClick(func() { onSelect(id) }).Children(func() {
				if src.Icon != "" {
					CrGlyph(c, src.Icon, k.Ink, 16)
				}
				ui.Text(c, src.Name).Font(Mono).FontSize(12).LineHeight(1.33).TextColor(k.Ink).Wrap().Width(cell - 18)
				if src.Meta != "" {
					// 13px lines, the CSS's normal height for 10px mono.
					mw, _ := c.MeasureText(0, ui.Span{Text: src.Meta, Font: Mono, Size: 10})
					lines := max(1, float32(math.Ceil(float64(mw/(cell-18)))))
					ui.Text(c, src.Meta).Font(Mono).FontSize(10).LineHeight(1.3).TextColor(k.Muted).Wrap().Width(cell - 18).Height(13 * lines)
				}
			})
		}
		ui.Column(c).Width(inner).Gap(6).Label(tsw(file, "FROM")).Children(func() {
			ui.Text(c, tsw(file, "FROM")).Font(Mono).FontSize(9).LetterSpacing(.9).TextColor(k.Muted).Height(12)
			for i := 0; i < len(sources); i += 2 {
				ui.Row(c).Width(inner).Gap(6).AlignItems(ui.Stretch).Children(func() {
					card(sources[i])
					if i+1 < len(sources) {
						card(sources[i+1])
					}
				})
			}
		})
	}
	say := func(text string, col ui.Color) {
		// MyGo sets this serif a pixel lower again than its mono: lifted by one.
		ui.Box(c).Padding(0, 0, 1, 0).Margin(-1, 0, 0, 0).Children(func() {
			ui.Text(c, text).Font(Serif).FontSize(12).LineHeight(1.4).TextColor(col).Wrap().Width(inner)
		})
	}
	if choice != nil && choice.Consequence != "" {
		say(choice.Consequence, k.Ink)
	}
	reason := problem
	if reason == "" && choice != nil {
		reason = choice.Refusal
	}
	if reason != "" {
		say(reason, k.Wait)
	}
	primary := tsw(file, "CREATE")
	if choice != nil && choice.Primary != "" {
		primary = choice.Primary
	}
	ui.Row(c).Width(inner).Gap(8).Children(func() {
		p7SheetFootButton(c, k, tsw(file, "CANCEL"), false, busy, onCancel)
		p7SheetFootButton(c, k, primary, true, busy || (choice != nil && choice.Refusal != ""), onPrimary).Grow(1)
	})
}

// newDeviceDialog is new-sheet.css · .cr-new-device-dialog: a modal 460 wide (at most the window less
// 32), centred, 16 in with a 2px rule round it and a hard 4/4 shadow, over a dark backdrop; the
// sheet inside 4 in, its parts 10 apart. Escape closes it.
func newDeviceDialog(c *ui.Context, k Ink, w, h float32, dismiss func(), body func(inner float32)) {
	if dismiss != nil && c.Shortcut(0, ui.KeyEscape) {
		dismiss()
		return
	}
	width := min(460, w-32)
	inner := width - 2*16 - 2*2 - 2*4
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(100).Background(ui.RGB(16, 13, 8).Alpha(.58)).AlignItems(ui.Center).Justify(ui.Center).
		OnClick(func() {}).Children(func() {
		// 4 in at the top in the renderer; MyGo sets mono a pixel lower than Chrome does.
		ui.Column(c).Width(width).Padding(16+2+3, 16+2+4, 16+2+3, 16+2+4).Gap(10).Background(k.Card).InsetShadow(0, 0, 0, 2, k.Rule).Radius(8).
			Shadow(4, 4, 0, 0, ui.RGB(45, 42, 32).Alpha(.18)).Label("New device").OnClick(func() {}).Children(func() { body(inner) })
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
	newDeviceDialog(c, k, w, h, closeIt, func(inner float32) {
		var fields func()
		if selected == "cloud" {
			fields = func() {
				task := mkt("SANDBOX_ORDER_WORDS.task")
				// new-sheet.css · .cr-ws-input: 30 high, on the soft line.
				if sheetInput(c, k, "sandbox-task", task, task, &d.task).Height(30).Border(1, k.Hair2).FillWidth().Submitted() {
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
