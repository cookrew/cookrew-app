package app

import (
	"github.com/egoist/mygo/ui"
)

// THE SAME TWO FACTS, ON EVERY VIEW OF A CARD (nodes/DialTag.tsx): what the
// agent is running on, `opus max`, beside what it is. Nothing at all when
// nothing is recorded: an empty chip is itself a claim.

// dialTag draws id's tag as a chip; stack puts the model and the effort on
// their own lines (the narrow surfaces), so a long model clips alone.
func (s *Store) dialTag(c *ui.Context, k Ink, id string, size float32, stack bool) {
	t := s.tagOf(id)
	tag := tuningTag(t)
	if tag == "" {
		return
	}
	title := tuningTitle(t)
	chip := ui.Row(c).Padding(1, 5).Radius(k.R(3)).InsetShadow(0, 0, 0, 1, k.Hair2).Shrink(1).MinWidth(0).Key("dial-tag-" + id)
	if title != "" {
		chip.Label(title)
	}
	if !stack {
		chip.Children(func() {
			ui.Text(c, tag).Font(k.mono()).FontSize(size).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
		})
		return
	}
	model, effort := tuningWords(t)
	chip.Children(func() {
		ui.Column(c).Shrink(1).MinWidth(0).Children(func() {
			if model != nil {
				ui.Text(c, *model).Font(k.mono()).FontSize(size).TextColor(k.InkSoft).SingleLine()
			}
			if effort != nil {
				ui.Text(c, *effort).Font(k.mono()).FontSize(size).TextColor(k.InkSoft).NoWrap()
			}
		})
	})
}
