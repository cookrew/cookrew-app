package app

import (
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The entries that sat in the ⋯ menu as stopgaps, at the renderer's own
// places: the remote desktop button of the view's toolbar and of the full
// view's tools (zoom/ViewTools.tsx · RemoteDeskButton), the new-agent picker's
// "open now" rows (prompt/WhoPicker.tsx · OpenNowRows, which the Dock hands
// its acts.onSource), and "open this team" (import-request.ts), which the
// Seats tab's OPEN asks and a cookrew://import link would.

// canShareScreen is ViewTools.tsx · canShareScreen: this surface has the screen picker.
func (s *Store) canShareScreen() bool {
	_, ok := s.desk()
	return ok
}

// remoteDeskButton is RemoteDeskButton in the view's toolbar: this machine's
// screen, to reach from another device. Nothing where the picker is not.
func (s *Store) remoteDeskButton(c *ui.Context, k Ink) {
	if !s.canShareScreen() {
		return
	}
	label := tsw("zoom/ViewTools.tsx", "Remote desktop")
	ui.Box(c).Size(28, 28).Radius(k.R(6)).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		k.Glyph(c, "popout", k.Ink, 15)
	}).Key("view-tool-desk").Label(label).OnClick(func() { s.openSourcePicker("", true) })
}

// stageDeskTool is the same button in the full view's tools row (StageView.tsx).
func (s *Store) stageDeskTool(c *ui.Context, k Ink) {
	if !s.canShareScreen() {
		return
	}
	label := tsw("zoom/ViewTools.tsx", "Remote desktop")
	ui.Box(c).Size(s.geo().toolW, s.geo().toolH).Radius(k.R(6)).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		k.Glyph(c, "fv-desk", k.Ink, 13)
	}).Key("tool-fv-desk").Label(label).OnClick(func() { s.openSourcePicker("", true) })
}

// openNowShown is WhoPicker.tsx's test for the "open now" group: always with
// an empty search, and while the search is a start of its title.
func openNowShown(query string) bool {
	q := jsTrim(query)
	return q == "" || strings.HasPrefix("open now", jsLower(q))
}

// openNowRows is the picker's "open now" group (OpenNowRows): here, the
// window picker (Dock.tsx · acts.onSource → openSourcePicker()). A bare shell
// and the saved roles, which the renderer lists here too, are made through
// make-card.ts, not yet in this port.
func (s *Store) openNowRows(c *ui.Context, k Ink, query string, done func()) {
	if !s.canShareScreen() || !openNowShown(query) {
		return
	}
	const file = "prompt/WhoPicker.tsx"
	ui.Text(c, k.caps(tsw(file, "open now"))).Font(k.mono()).FontSize(9).LetterSpacing(k.track(0.8)).TextColor(k.Muted).Padding(4, 4, 0, 4)
	label := tsw(file, "Window or screen")
	ui.Row(c).Height(32).Padding(0, 6).Gap(8).AlignItems(ui.Center).Radius(k.R(6)).Children(func() {
		ui.Text(c, label).Font(k.mono()).FontSize(12).TextColor(k.Ink).NoWrap()
	}).Key("who-open-source").Label(label).OnClick(func() {
		s.openSourcePicker("", false)
		done()
	})
}

// RequestImport is import-request.ts · requestImport: the import sheet on
// address (@owner/team, or "" for an empty field), as a cookrew://import link
// lands and as the Seats tab's OPEN asks. The account sheet gets out of the
// way (AccountSurface.tsx listens too). False where no import sheet answers.
func (s *Store) RequestImport(address string) bool {
	if !s.importRequestable() {
		return false
	}
	s.account.sheet = nil
	s.openImportServed(address)
	return true
}

// importRequestable: whether anything would answer (no sheet, no OPEN button).
func (s *Store) importRequestable() bool {
	_, ok := s.src.(source.Serve)
	return ok
}

// openTeamButton is SeatsTab.tsx · OpenTeam: a held seat's team, opened in the app.
func (s *Store) openTeamButton(c *ui.Context, k Ink, team string) {
	if !s.importRequestable() {
		return
	}
	acctBtn(c, k, tsw("account/SeatsTab.tsx", "OPEN"), "revoke", false, func() { s.RequestImport(team) })
}
