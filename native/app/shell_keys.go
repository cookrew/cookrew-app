package app

import (
	"github.com/egoist/mygo/ui"
)

// A SHELL ON A PHONE IS TYPED INTO, NOT SENT TO (owner 12-25: 「Shell主要是console和手机原生app端的体验不
// 好」). Its foot had the agents' box: a command was written blind of the prompt, with no completion
// and a tray of keys behind a ^. A tap on the terminal now brings the phone's keyboard, what is typed
// goes in as typed, and the foot holds the keys that keyboard has not: Tab, Ctrl (held for the next
// letter), Esc, ⌃C, the arrows, paste and the signs a shell is made of. While it is typed into, the
// keys take the whole row and the capsule steps aside; Done puts the keyboard away.

// shellKeyer is a screen that takes a phone's keys (the grid; the desktop's terminal has a keyboard).
type shellKeyer interface {
	PressKey(mods ui.Modifiers, key ui.Key) bool
	ArmCtrl(on bool)
	CtrlArmed() bool
}

type shellKey struct {
	face, label string
	glyph       bool
	mods        ui.Modifiers
	key         ui.Key
	seq         string // what it sends where the screen encodes no keys, or a sign
	repeat      bool
}

var shellKeys = []shellKey{
	{face: "Tab", label: "Tab, complete", key: ui.KeyTab, seq: "\t"},
	{face: "Ctrl", label: "Control, for the next letter"},
	{face: "Esc", label: "Escape", key: ui.KeyEscape, seq: "\x1b"},
	{face: "⌃C", label: "Control C, interrupt", mods: ui.Ctrl, key: ui.KeyC, seq: "\x03"},
	{face: "key-up", label: "Arrow up", glyph: true, key: ui.KeyUp, seq: "\x1b[A", repeat: true},
	{face: "key-down", label: "Arrow down", glyph: true, key: ui.KeyDown, seq: "\x1b[B", repeat: true},
	{face: "key-left", label: "Arrow left", glyph: true, key: ui.KeyLeft, seq: "\x1b[D", repeat: true},
	{face: "key-right", label: "Arrow right", glyph: true, key: ui.KeyRight, seq: "\x1b[C", repeat: true},
	{face: "paste", label: "Paste from the clipboard", glyph: true},
	{face: "/", label: "/", seq: "/"},
	{face: "-", label: "-", seq: "-"},
	{face: "|", label: "|", seq: "|"},
	{face: "~", label: "~", seq: "~"},
}

const (
	shellKeyH = 36
	shellKeyW = 42
	// shellPagerH is the room of the deck's dots, a typed shell's too.
	shellPagerH = 36
)

// shellFoot is the foot of a shell's view on a phone, in place of the prompt box.
func (s *Store) shellFoot(c *ui.Context, k Ink, a *FleetAgent, w, h float64) {
	p := &s.pr
	p.trayUp, p.grow, p.narrow, p.focus = false, 0, true, false
	typing := s.shellTyping()
	pw, x, y := w-16, 8.0, h-promptNarrowBottom-promptBoxH
	if k.sorbet != nil && w >= 360 && !typing {
		pw, x = w-2*sorbetMargin, sorbetMargin
	}
	if !typing {
		s.gulp.pillX = float32(x)
		s.promptPill(c, k, x, y, false)
		x, pw = x+pillW+pillGapNarrow, pw-pillW-pillGapNarrow
	} else {
		steadyGap(c)
	}
	svc := c.Services()
	bar := ui.Row(c.Key("shell-keys")).Size(float32(pw), promptBoxH).AlignItems(ui.Center).Radius(k.R(24)).Background(k.Card).Clip().
		Label("Keys for " + a.Name)
	if k.sorbet != nil {
		bar.Radius(k.R(17)).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 5, 14, 0, k.shadow(k.sorbet.shadow))
	} else {
		bar.InsetShadow(0, 0, 0, 1.5, k.Hair2)
	}
	At(bar.Children(func() {
		// A press on a key leaves the keyboard up; the row swipes for the rest of them.
		ui.ScrollHorizontal(c.Key("shell-keys-row")).Grow(1).Shrink(1).MinWidth(0).Height(promptBoxH).Padding(0, 6).Gap(5).AlignItems(ui.Center).
			Scrollbars(false).KeepFocus().Children(func() {
			for i, key := range shellKeys {
				s.shellKeyEl(c, k, a.ID, i, key, svc)
			}
		})
		if typing {
			// Outside what keeps the focus: pressed, it takes it, and the keyboard goes.
			tapFeel(ui.Box(c.Key("shell-keys-hide")).Size(shellKeyW+8, shellKeyH).Margin(0, 6).Shrink(0).Radius(k.R(12)).Background(k.Ink).
				AlignItems(ui.Center).Justify(ui.Center).Label("Hide the keyboard").OnClick(func() {}).Children(func() {
				ui.Text(c, "Done").Font(k.face()).FontSize(12.5).FontWeight(700).LineHeight(1).TextColor(k.Card).NoWrap()
			}), k.Card, k.R(12))
		} else {
			steadyGap(c)
		}
	}), x, y)
}

func (s *Store) shellKeyEl(c *ui.Context, k Ink, id string, i int, key shellKey, svc ui.Services) {
	bg, fg := k.Paper2, k.Ink
	if key.face == "Ctrl" && s.shellCtrlArmed() {
		bg, fg = k.Ink, k.Card
	}
	el := ui.Box(c.Key("shell-key-"+key.label)).Height(shellKeyH).MinWidth(shellKeyW).Padding(0, 8).Shrink(0).Radius(k.R(12)).Background(bg).
		AlignItems(ui.Center).Justify(ui.Center).Label(key.label).Children(func() {
		if key.glyph {
			k.Glyph(c, key.face, fg, 14)
			return
		}
		ui.Text(c, key.face).Font(Mono).FontSize(13).FontWeight(600).LineHeight(1).TextColor(fg).NoWrap()
	})
	// As the tray's (p8_term_keys.go): it fires on release, so a swipe over it types nothing, and a held
	// arrow repeats.
	el.HandleInput(s.termKeyInput(id, i, termKey{seq: key.seq, repeat: key.repeat, press: func() { s.shellPress(id, key, svc) }}, svc))
}

// shellTyping is whether a shell on a phone has the keyboard.
func (s *Store) shellTyping() bool {
	return s.deep.phone && s.term != nil && s.term.id == s.full && s.term.shell && s.term.hasKeys
}

func (s *Store) shellKeyer(id string) shellKeyer {
	if s.term == nil || s.term.id != id {
		return nil
	}
	keyer, _ := s.term.Scr.(shellKeyer)
	return keyer
}

func (s *Store) shellCtrlArmed() bool {
	keyer := s.shellKeyer(s.full)
	return keyer != nil && keyer.CtrlArmed()
}

// shellPress is a key of the foot pressed.
func (s *Store) shellPress(id string, key shellKey, svc ui.Services) {
	keyer := s.shellKeyer(id)
	switch {
	case key.face == "paste":
		s.pasteKey(svc, id)
	case key.face == "Ctrl":
		if keyer != nil {
			keyer.ArmCtrl(!keyer.CtrlArmed())
			s.term.wantKeys = true // the letter is typed next
		}
	case key.key != 0 && keyer != nil && keyer.PressKey(key.mods, key.key):
	default:
		s.typeKeys(id, key.seq)
	}
}
