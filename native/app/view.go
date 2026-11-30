package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// View is the window's content.
//
// P0 PLACEHOLDER: it proves the data path end to end (daemon or relay →
// source → store → frame). P2 replaces it with the Header, the Dock and the
// zoom frame ported from src/renderer/src/{Header,Dock}.tsx and zoom/.
func (s *Store) View(c *ui.Context) {
	t := c.Theme()
	ui.Column(c).Fill().Center().Gap(10).Padding(24).Children(func() {
		ui.Text(c, "Cookrew").FontSize(26).Bold()
		link := s.Link
		if link == "" {
			link = "connecting"
		}
		ui.Text(c, "link: "+link).TextColor(t.TextMuted)
		switch {
		case s.Err != "":
			ui.Text(c, s.Err).TextColor(t.TextMuted)
		case s.Workspace == nil:
			ui.Text(c, "loading workspace…").TextColor(t.TextMuted)
		default:
			ui.Text(c, s.Workspace.Name).FontSize(18)
			ui.Text(c, fmt.Sprintf("%d cards · %s", len(s.Workspace.Nodes), s.Workspace.Dir)).TextColor(t.TextMuted)
		}
	})
}
