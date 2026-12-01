package app

import "github.com/egoist/mygo/ui"

// consolePairPage is the console's pair page (console-main.tsx · ConsolePairPage,
// dev 0.6.109): console.cookrew.dev/pair, a phone typing the code a computer
// showed (new-thing/pair-code.ts). Until console/ConsolePairPage.tsx is drawn
// here (P5's), the page is the mark alone, as ConsoleShell shows while a chunk
// comes.
func (a *ConsoleApp) consolePairPage(c *ui.Context, k Ink) {
	ui.Column(c).Fill().Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center).Label("Cookrew").Children(func() {
		ui.Text(c, "Cookrew").Font(Serif).FontSize(34).FontWeight(600).TextColor(k.Ink)
	})
}
