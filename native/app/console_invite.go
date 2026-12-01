package app

import "github.com/egoist/mygo/ui"

// consoleInvitePage is the console's invite view (ConsoleShell.tsx, dev
// 0.6.109: console.cookrew.dev/invite#<token>, a room's Join page, signed in
// or not). Until console/ConsoleInvite.tsx is drawn here (P5's), the page is
// what ConsoleShell shows while that chunk comes: the mark alone, busy.
func (a *ConsoleApp) consoleInvitePage(c *ui.Context, k Ink, notice string) {
	_ = notice
	ui.Column(c).Fill().Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Label("Cookrew").Children(func() {
		ui.Text(c, "Cookrew").Font(Serif).FontSize(34).FontWeight(600).TextColor(k.Ink)
	})
}
