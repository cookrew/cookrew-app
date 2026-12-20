package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// THE CONSOLE'S ORDERS ON THEIR WAY: with no machine yet, the card under the bar says what a
// START CLOUD SANDBOX started (Starting Sandbox 1…) from the press until the machine is there,
// and the machine's sentence when it failed.

// consoleOrderSay is one order's sentence on the console's card.
func consoleOrderSay(o sandboxOrder) string {
	name := shownOr(o.Name, "Cloud sandbox")
	switch o.State {
	case "failed":
		if e := strings.TrimRight(shownSentence(o.Error), "."); e != "" {
			return name + " could not start: " + e + "."
		}
		return name + " could not start. Try again."
	case "ready":
		return name + " is ready. Opening it…"
	case "ending":
		return name + " is ending."
	case "queued":
		return "Starting " + name + "… waiting for a free slot."
	}
	return "Starting " + name + "…"
}

// consoleStarting is the first order still on its way, the card's sentence instead of "No machines yet".
func consoleStarting(pending []sandboxOrder) (sandboxOrder, bool) {
	for _, o := range pending {
		if starting(o) || o.State == "ready" {
			return o, true
		}
	}
	return sandboxOrder{}, false
}

// consoleOrderRows draws each order the card does not already say: a failed one with its Dismiss,
// and every other one by its sentence.
func (s *Store) consoleOrderRows(c *ui.Context, k Ink, p *sandboxPanel, pending []sandboxOrder, said string) {
	for _, o := range pending {
		say := consoleOrderSay(o)
		if say == said {
			continue
		}
		id := o.ID
		ui.Row(c.Key("cd-order-" + id)).FillWidth().Gap(12).AlignItems(ui.Center).Label(say).Children(func() {
			ui.Text(c, say).Font(k.face()).FontSize(14).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Grow(1).Shrink(1)
			if o.State == "failed" {
				cdQuiet(c, k, "Dismiss", false, func() { s.dismissOrder(p, id) }).Key("cd-order-dismiss-" + id)
			}
		})
	}
	if line := dockSandboxLine(p); line != "" {
		cdLine(c, k, line)
	}
}
