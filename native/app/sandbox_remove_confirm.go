package app

import (
	"github.com/egoist/mygo/ui"
)

// REMOVING A SANDBOX ASKS FIRST (owner 12-20: "删除带确认"). A cloud sandbox's
// Remove ends its microVM, and every file, change and agent's work in it goes
// with it: nothing keeps a copy. So the one press that does that asks once, in
// the same sheet on the dock's row, its foot, the devices tile and a phone.
// Dismissing a failed order asks nothing: that order holds nothing.

// sandboxConfirm is the Remove a sheet is asking about.
type sandboxConfirm struct {
	id, name string
	by       *Store // the store whose orders the panel reads; its Remove is the one sent
}

// The sheet's words, kept together so a test reads the promise it makes.
const (
	sandboxRemoveTitle   = "Remove this sandbox?"
	sandboxRemoveWarning = "Everything in it goes with it — its files, the changes its agents made and their sessions — and cannot be brought back. Bring back any changes you want to keep first."
	sandboxRemoveConfirm = "Remove sandbox"
)

// askRemoveSandbox opens the sheet for an order's Remove; the order is ended only from the sheet.
func (s *Store) askRemoveSandbox(p *sandboxPanel, id string) {
	if p == nil || p.busy != "" {
		return
	}
	name := "Cloud sandbox"
	for _, o := range p.orders {
		if o.ID == id {
			name = shownOr(o.Name, name)
		}
	}
	p.confirm = &sandboxConfirm{id: id, name: name, by: s}
}

// sandboxRemoveSheets draws the sheet for whichever panel asks: this window's or the dock's owner.
func (s *Store) sandboxRemoveSheets(c *ui.Context, k Ink, ww, wh float32) {
	seen := map[*sandboxPanel]bool{}
	for _, st := range []*Store{s, s.dockOwner()} {
		p := st.teams.sandboxes
		if p == nil || p.confirm == nil || seen[p] {
			continue
		}
		seen[p] = true
		sandboxRemoveSheet(c, k, p, ww, wh)
	}
}

// sandboxRemoveSheet is confirm.go's close sheet in a sandbox's words: modal, Escape or the scrim cancels.
func sandboxRemoveSheet(c *ui.Context, k Ink, p *sandboxPanel, ww, wh float32) {
	ask := p.confirm
	cancel := func() { p.confirm = nil }
	remove := func() {
		p.confirm = nil
		ask.by.endSandbox(p, ask.id)
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(100).Background(k.Scrim).Key("sandbox-remove-scrim").Modal().OnClick(cancel).Children(func() {
		if c.Shortcut(0, ui.KeyEscape) {
			cancel()
		}
		pw := min(float32(520), ww-24)
		inner := pw - 30
		line := float32(12.5 * 1.5)
		h := float32(152) + (max(1, textLines(c, Sans, sandboxRemoveWarning, 12.5, 400, inner))-1)*line
		panel := ui.Column(c).Absolute().Left((ww-pw)/2).Top((wh-h)/2).Width(pw).Padding(14).Gap(10).
			Background(k.Card).Radius(k.R(12)).Border(1, k.Hair2).InsetShadow(3, 0, 0, 0, k.Spine()).
			Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow))
		k.Panel(panel, "sheet").Key("sandbox-remove-panel").Label(sandboxRemoveTitle).OnClick(func() {}).Children(func() {
			ui.Row(c).Height(25).Gap(8).AlignItems(ui.Center).Padding(0, 1).Children(func() {
				ui.Text(c, "✕").FontSize(14).FontWeight(600).TextColor(k.Ink)
				ui.Text(c, sandboxRemoveTitle).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).NoWrap()
			})
			ui.Text(c, ask.name).Font(Mono).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine().Width(inner)
			ui.Text(c, sandboxRemoveWarning).Font(Sans).FontSize(12.5).LineHeight(1.5).TextColor(k.Ink).Wrap().Width(inner)
			ui.Row(c).Width(inner).Height(27).Gap(8).Justify(ui.End).Margin(4, 0, 0, 0).Children(func() {
				button := func(label string, primary bool, do func()) {
					bg, fg, border := k.Card, k.Ink, k.Rule
					if primary {
						bg, fg, border = k.Ink, k.Paper, k.Ink
					}
					tapFeel(ui.Box(c).Height(27).Padding(0, 10).Radius(k.R(6)).Background(bg).Border(1, border).AlignItems(ui.Center).Justify(ui.Center).
						Children(func() {
							ui.Text(c, Caps(label)).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(fg).NoWrap()
						}).Key("sandbox-remove-"+label).Focusable().Label(label).OnClick(do), k.Ink, k.R(6))
				}
				button("Cancel", false, cancel)
				button(sandboxRemoveConfirm, true, remove)
			})
		})
	})
}
