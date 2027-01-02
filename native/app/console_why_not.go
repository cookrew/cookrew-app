package app

import (
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// THE MACHINES THAT CANNOT BE GONE INTO SAY WHY, ON THE CONSOLE'S LANDING PAGE. No console has a
// Devices level (owner 2026-12-19), and a machine's own words (console.StandingOf: switched off, to
// update, a pass it did not take) were then on no page: the card said that none can be opened, and
// not why. A machine says it here whichever asked it first: the level's read, or the door the app
// went to by itself, whose refusal is the notice. The console and the phone app.

// consoleWhyNot is the machines that say why they cannot be gone into. Not one that can be (its
// Open key), nor a sandbox that stopped answering (its own row, with Remove), nor one to pair (the
// banner, with its button), nor one whose words the notice over the card is saying.
func consoleWhyNot(machines []console.ConsoleMachine, notice string) []console.ConsoleMachine {
	var out []console.ConsoleMachine
	for _, m := range machines {
		switch {
		case m.Standing == "live", m.Standing == "reading", m.Standing == "locked":
		case m.Say == "", m.Say == notice, m.Say == console.SealedOnlyTile:
		case m.Row.Sandbox != nil && !m.Row.Online:
		default:
			out = append(out, m)
		}
	}
	return out
}

// whyNotRows draws each: its name, and its words under it.
func whyNotRows(c *ui.Context, k Ink, machines []console.ConsoleMachine) {
	for _, m := range machines {
		name := shownOr(m.Row.Name, "Your machine")
		landingMachineRow(c, k, "cd-why-"+m.Row.ID, name+", cannot be opened", name, m.Say, nil)
	}
}

// landingMachineRow is one machine on the landing page's card: its name, what stands beside it,
// and its words under.
func landingMachineRow(c *ui.Context, k Ink, key, label, name, words string, beside func()) {
	ui.Column(c.Key(key)).FillWidth().Gap(6).Padding(10, 12).Radius(k.R(8)).Border(1, k.Hair2).Label(label).Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, name).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
			if beside != nil {
				beside()
			}
		})
		ui.Text(c, words).Font(k.face()).FontSize(13).LineHeight(1.45).TextColor(k.InkSoft).Wrap()
	})
}
