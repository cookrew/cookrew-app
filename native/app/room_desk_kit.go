package app

import (
	"github.com/egoist/mygo/ui"
)

// The room desk's look: gulpill's palette (brand/tokens.css) on light, its own
// dark twin at night; rounded, airy, the capsule shape for its core controls.

type deskInk struct {
	Bg, Surface, Ink, Soft, Divider           ui.Color
	Agent, AgentBg, AgentText                 ui.Color
	Coral, CoralBg, CoralText                 ui.Color
	Action, OnAction, Focus, Danger, DangerBg ui.Color
	Scrim                                     ui.Color
	Wide, Lift, Note                          ui.Color // drop shadows, through k.shadow (a flat theme drops them)
	K                                         Ink
	R                                         func(float32) float32
	Tap                                       float32 // the least a press target is: 44 on a phone, 32 with a mouse
	Phone                                     bool
}

func deskInkOf(k Ink, phone bool) deskInk {
	p := deskInk{
		Bg: ui.Hex("#FFF9F1"), Surface: ui.Hex("#FFFFFF"), Ink: ui.Hex("#322E5B"), Soft: ui.Hex("#655F7D"), Divider: ui.Hex("#E5DEDA"),
		Agent: ui.Hex("#786EF5"), AgentBg: ui.Hex("#EFEDFF"), AgentText: ui.Hex("#493DA8"),
		Coral: ui.Hex("#FF8564"), CoralBg: ui.Hex("#FFE9E0"), CoralText: ui.Hex("#923B24"),
		Action: ui.Hex("#5045BF"), OnAction: ui.Hex("#FFFFFF"), Focus: ui.Hex("#493DA8"), Danger: ui.Hex("#A12A1E"), DangerBg: ui.Hex("#FCE8E6"),
		Scrim: ui.RGB(50, 46, 91).Alpha(.32),
		Wide:  k.shadow(ui.RGB(50, 46, 91).Alpha(.08)), Lift: k.shadow(ui.RGB(50, 46, 91).Alpha(.16)), Note: k.shadow(ui.RGB(50, 46, 91).Alpha(.06)),
		K: k, R: k.R, Tap: 32, Phone: phone,
	}
	if k.Dark {
		p.Bg, p.Surface, p.Ink, p.Soft, p.Divider = ui.Hex("#1D1A30"), ui.Hex("#27233D"), ui.Hex("#F4F1FB"), ui.Hex("#BDB7D2"), ui.Hex("#3B3655")
		p.AgentBg, p.AgentText, p.Agent = ui.Hex("#2F2A58"), ui.Hex("#CEC8FF"), ui.Hex("#9D95FF")
		p.CoralBg, p.CoralText, p.Coral = ui.Hex("#43291F"), ui.Hex("#FFC6B4"), ui.Hex("#FF9A7E")
		p.Action, p.Focus, p.Danger, p.DangerBg = ui.Hex("#786EF5"), ui.Hex("#CEC8FF"), ui.Hex("#FFB4AB"), ui.Hex("#4A2320")
		p.Scrim = ui.RGB(0, 0, 0).Alpha(.5)
	}
	if phone {
		p.Tap = 44
	}
	return p
}

// deskText is the desk's body text.
func deskText(c *ui.Context, text string, size float32, col ui.Color) ui.Element {
	return ui.Text(c, text).Font(Sans).FontSize(size).LineHeight(1.45).TextColor(col)
}

// deskButton kinds.
const (
	btnPrimary = "primary"
	btnQuiet   = "quiet"
	btnAgent   = "agent"
	btnCoral   = "coral"
	btnDanger  = "danger"
)

// deskButton is a rounded press: at least the desk's tap height, its words
// in the middle, the press language (tapButton), a clear focus ring.
func deskButton(c *ui.Context, p deskInk, key, label, kind string, disabled bool, click func()) ui.Element {
	bg, fg, edge := p.Surface, p.Ink, p.Divider
	switch kind {
	case btnPrimary:
		bg, fg, edge = p.Action, p.OnAction, p.Action
	case btnAgent:
		bg, fg, edge = p.AgentBg, p.AgentText, p.AgentBg
	case btnCoral:
		bg, fg, edge = p.CoralBg, p.CoralText, p.CoralBg
	case btnDanger:
		bg, fg, edge = p.DangerBg, p.Danger, p.DangerBg
	}
	b := ui.Box(c).Key(key).MinHeight(p.Tap).MinWidth(p.Tap).Padding(0, 14).Radius(p.R(999)).Background(bg).Border(1, edge).
		AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Role(ui.RoleButton).Label(label).Focusable().FocusRingColor(p.Focus)
	b = tapButton(b, fg, 999, disabled, click)
	return b.Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(13).FontWeight(600).TextColor(fg).NoWrap()
	})
}

// half is a corner of v, rounded by the skin's r; a pill's 999 stays the capsule shape a theme keeps.
func half(r func(float32) float32, v float32) float32 { return r(v) }

// deskChip is a small rounded label (a state, a mark): words, never colour alone.
func deskChip(c *ui.Context, p deskInk, text string, bg, fg ui.Color) ui.Element {
	return ui.Box(c).Height(22).Padding(0, 9).Radius(p.R(999)).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(11.5).FontWeight(600).TextColor(fg).NoWrap()
	})
}

// deskCoin is a person's (or an agent's) round initials.
func deskCoin(c *ui.Context, p deskInk, name string, agent bool, size float32) {
	bg, fg := p.CoralBg, p.CoralText
	text := p7InitialsOf(name)
	if agent {
		bg, fg, text = p.AgentBg, p.AgentText, "✦"
	}
	ui.Box(c).Size(size, size).Radius(p.R(size / 2)).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(size * 0.4).FontWeight(700).TextColor(fg).NoWrap().LineHeight(1)
	})
}

// deskField is a one-line or many-line text box in the desk's dress.
func deskField(c *ui.Context, p deskInk, key, label, hint string, value *string, lines bool) ui.Element {
	var f ui.Element
	if lines {
		f = imeTextAreaBase(c.Key(key), value).Padding(10, 12).MinHeight(max(p.Tap, 44)).MaxHeight(140)
	} else {
		f = imeTextInputBase(c.Key(key), value).Padding(0, 12).Height(p.Tap + 4)
	}
	return f.Label(label).Placeholder(hint).PlaceholderColor(p.Soft).Font(Sans).FontSize(14).TextColor(p.Ink).
		Background(p.Surface).Border(1, p.Divider).Radius(p.R(12)).FocusRingColor(p.Focus)
}

// deskTaskStateColors is a task state's chip: an icon and words, coloured by meaning.
func deskTaskState(p deskInk, w *roomDeskWords, state string) (string, ui.Color, ui.Color) {
	words := w.State[state]
	switch state {
	case taskWaitingInput, taskWaitingReview:
		return "● " + words, p.CoralBg, p.CoralText
	case taskDone:
		return "✓ " + words, p.AgentBg, p.AgentText
	case taskFailed:
		return "! " + words, p.DangerBg, p.Danger
	case taskCancelled:
		return "– " + words, p.Bg, p.Soft
	case taskRunning:
		return "◐ " + words, p.AgentBg, p.AgentText
	}
	return "○ " + words, p.Bg, p.Soft
}
