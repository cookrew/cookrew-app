package app

import (
	"encoding/json"
	"math"
	"time"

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
	// One pair code for a computer, a phone and a watch, shown here (pair-code.ts): desktop only.
	password      string
	needsPassword bool // until watchState says the account is passwordless
	minting       bool
	pairProblem   string
	pairing       *p5Pairing
}

// newSheetView is NewSheet.tsx (new-sheet.css): its heading, fields, the FROM
// grid of two columns of cards (icon, name, meta; the chosen one amber with the
// deep amber's double edge, as p7TemplateGrid draws a template's), what the
// choice does, a refusal, CANCEL and the choice's primary in an auto/1fr foot.
// face is the type the dialog inherits: Inter in the desktop's window, the
// console page's serif there (.cr-ws-say sets no font of its own).
func newSheetView(c *ui.Context, k Ink, inner float32, face, title string, fields func(), sources []newSource, selected, problem string, busy bool,
	onSelect func(string), onCancel, onPrimary func()) {
	const file = "new-thing/NewSheet.tsx"
	var choice *newSource
	for i := range sources {
		if sources[i].ID == selected {
			choice = &sources[i]
		}
	}
	newSheetHead(c, k, Caps(title))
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
	say := func(text string, col ui.Color) { newSheetSay(c, k, face, text, col, inner) }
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

// newSheetHead is .cr-ws-new-head: 11 mono at .1em.
func newSheetHead(c *ui.Context, k Ink, head string) {
	// 14 high, as Chrome lays the line; MyGo's mono line comes out 14.52 and the dialog half a pixel taller.
	ui.Text(c, head).Font(Mono).FontSize(11).LetterSpacing(1.1).LineHeight(14.0 / 11).TextColor(k.Ink).Height(14)
}

// newSheetSay is .cr-ws-say (and .refused, in col): 12/1.4 across the sheet, in the inherited face.
func newSheetSay(c *ui.Context, k Ink, face, text string, col ui.Color, inner float32) {
	if face != Serif {
		// Inter's lines sit a pixel lower in MyGo than in Chrome at 12/1.4, as p1Consequence has it.
		ui.Text(c, text).Font(face).FontSize(12).LineHeight(1.4).TextColor(col).Wrap().Width(inner).Translate(0, -1)
		return
	}
	// MyGo sets this serif a pixel lower again than its mono: lifted by one.
	ui.Box(c).Padding(0, 0, 1, 0).Margin(-1, 0, 0, 0).Children(func() {
		ui.Text(c, text).Font(face).FontSize(12).LineHeight(1.4).TextColor(col).Wrap().Width(inner)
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
		// The dialog's 16 and 2px rule, the sheet's own 4 above and 2 below (new-sheet.css).
		ui.Column(c).Width(width).Padding(16+2+4, 16+2+4, 16+2+2, 16+2+4).Gap(10).Background(k.Card).InsetShadow(0, 0, 0, 2, k.Rule).Radius(8).
			Shadow(4, 4, 0, 0, ui.RGB(45, 42, 32).Alpha(.18)).Label("New device").OnClick(func() {}).
			Children(func() { body(inner) })
	})
}

func (s *Store) openNewDevice() { s.openNewDeviceOn("") }

// openNewDeviceOn is DesktopDeviceCreation's open(choice): the dialog on a tile
// when one is named (⋯ → Apple Watch on the watch, the phone hint on the phone).
func (s *Store) openNewDeviceOn(choice string) {
	s.moreOpen = false
	d := &newDeviceSheet{choice: choice, needsPassword: true}
	s.teams.device = d
	// A passwordless account is stepped up by its provider instead: no field to type in.
	if w, ok := s.watchSource(); ok && s.p5PairsHere() {
		later(s, 15*time.Second, w.WatchState, func(raw json.RawMessage, err error) {
			var st watchStateView
			if err == nil && json.Unmarshal(raw, &st) == nil {
				d.needsPassword = st.Account != "passwordless"
			}
		})
	}
	if p, _ := s.sandboxes(); p != nil {
		p.problem = ""
		if s.account.status.Username != "" {
			s.loadSandboxProviders(p)
		}
	}
}

// p5PairsHere: the codes are shown in this dialog on a signed-in desktop only.
func (s *Store) p5PairsHere() bool {
	_, remote := s.src.(*source.Remote)
	return !remote && !s.OnConsole && s.account.status.Username != ""
}

// p5PairDoor is the way into the dialog on a tile where there is one (the
// desktop's New device: the bridge has cloud sandboxes), else the old sheet.
func (s *Store) p5PairDoor(choice string, else_ func()) {
	_, remote := s.src.(*source.Remote)
	if p, _ := s.sandboxes(); p != nil && !remote && !s.OnConsole {
		s.openNewDeviceOn(choice)
		return
	}
	else_()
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
	busy := p.busy != "" || d.minting
	pairsHere := surface == "desktop" && username != ""
	isPair := selected == "computer" || selected == "phone" || selected == "watch"
	closeIt := func() {
		if !busy {
			s.teams.device = nil
			// A device paired here joins the account a moment later: the lists read again
			// (pairRevision); a phone's claim nobody answered is dropped (the pane's unmount).
			s.m13.row.read = false
			if d.pairing != nil {
				s.p5ClearPhonePair()
			}
		}
	}
	mint := func(kind string) {
		if d.needsPassword && d.password == "" {
			d.pairProblem = "Type your account password first."
			return
		}
		d.minting, d.pairProblem = true, ""
		s.p5MintPairCode(kind, d.password, func(code string, expiresAt, seen float64, problem string) {
			d.minting, d.password = false, ""
			if problem != "" {
				d.pairProblem = problem
				return
			}
			d.pairing = &p5Pairing{kind: kind, code: code, expiresAt: expiresAt, seen: seen, after: "waiting"}
		})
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
		case isPair && pairsHere:
			mint(selected)
		case isPair:
			// Reached only signed out (or on the console): every pair code is the account's, so signing in comes first.
			s.teams.device = nil
			if surface == "desktop" {
				s.openAccount()
			}
		}
	}
	newDeviceDialog(c, k, w, h, closeIt, func(inner float32) {
		if d.pairing != nil {
			s.p5PairPaneView(c, k, d, d.pairing, inner, closeIt)
			return
		}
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
		} else if isPair && pairsHere && d.needsPassword {
			fields = func() {
				if sheetInput(c, k, "pair-password", p5PairPassword, p5PairPassword, &d.password).Password().Height(30).Border(1, k.Hair2).FillWidth().Submitted() {
					submit()
				}
			}
		}
		problem := p.problem
		if problem == "" {
			problem = d.pairProblem
		}
		face := Sans
		if surface == "console" {
			face = Serif
		}
		newSheetView(c, k, inner, face, "New device", fields, sources, selected, problem, busy, func(id string) {
			d.choice = id
			d.pairProblem = ""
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
	// door only with its open). The orders and the tile are the row's (stopDevices).
	if p == nil {
		steadyGap(c)
		steadyGap(c)
		return
	}
	s.watchSandboxes()
	s.deviceDoor(c, k, true)
	if s.teams.device == nil {
		s.sandboxLine(c, k, p)
	} else {
		steadyGap(c)
	}
}
