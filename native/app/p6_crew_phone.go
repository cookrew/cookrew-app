package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// p6Narrow is ZoomView.tsx's narrow: a stage under 760 wide is a phone's.
func p6Narrow(w float64) bool { return w < 760 }

// p6LabelK is a phone's workspace label as the painter draws it: its 11 px
// words at caption (10) on screen (scene-words.ts · label).
const p6LabelK = 10.0 / 11

// p6PhoneLabel is the open workspace's label over its crew on a phone
// (zoom.css · .zv-grp at 759px, phone-type.css): the seal and the name on one
// line, 130 at most, the totals on the next under the name, 28 in; 11 px
// capitals 0.08 em apart, drawn at p6LabelK on screen.
func (s *Store) p6PhoneLabel(c *ui.Context, k Ink, ws *FleetWorkspace) ui.Element {
	f := float32(p6LabelK)
	return ui.Column(c).Gap(2 * f).Children(func() {
		ui.Row(c).Gap(8 * f).AlignItems(ui.Center).Children(func() {
			ui.Text(c, fmt.Sprint(len(ws.Agents))).Font(k.face()).FontSize(11*f).FontWeight(600).TextColor(k.OnSeal).
				Size(24*f, 24*f).TextAlign(ui.Center).LineHeight(2.18).Radius(k.R(3 * f)).Background(k.SealFill).Rotate(-6)
			ui.Text(c, k.caps(ws.Name)).Font(k.mono()).FontSize(11*f).LetterSpacing(k.track(0.88*f)).TextColor(k.Ink).NoWrap().
				MaxWidth(96*f).Padding(4*f, 2*f, 4*f+1, 2*f)
		})
		ui.Box(c).Margin(0, 0, 0, 28*f).Padding(4*f, 2*f, 4*f, 2*f).Children(func() {
			counts(c, k, ws.Counts, 11*f)
		})
	})
}
