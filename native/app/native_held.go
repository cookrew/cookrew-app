package app

// A SHEET OVER THE STAGE HOLDS THE STAGE'S WEB VIEWS BACK (owner 12-07: the
// Launch settings sheet, opened on the Agents stop, could not be scrolled at
// all; the TODO board pinned beside the crew scrolled behind it instead).
//
// A card's page is the system's own web view (native_page.go), under the
// window's content, given the pointer wherever MyGo places it. MyGo means
// what it paints over a web view to take the pointer there, but on the Mac
// the wheel still went to the page under a sheet, and IgnoreInput says in
// so many words that a web view inside it keeps taking the pointer. So the
// stage does not build its web views while a sheet, a panel or a menu stands
// over it: MyGo hides a web view no frame builds (its page kept loaded), and
// a hidden view takes nothing. Each card shows its cast meanwhile, as it does
// while its web view loads. What the sheets draw themselves (Magpie's page,
// in its sheet) is built after the stage and keeps its web view.

// sheetOverStage reports whether a sheet, a panel or a menu with a scrim or
// a catch-all press is drawn over the whole stage (window(): the overlays
// after the window's content).
func (s *Store) sheetOverStage() bool {
	a := &s.account
	return s.launch != nil ||
		(s.routing != nil && s.routing.open) ||
		s.modelGuide.sheetOpen ||
		a.sheet != nil || a.status.Locked ||
		s.moreOpen || s.cards.menu != nil ||
		s.wall != nil || s.renaming != nil || s.creating != nil || s.directories != nil ||
		s.board != nil || s.inspector != nil || s.skinSheet ||
		s.teams.open() || s.m13.open() || s.closing != "" ||
		s.p7CompanionOpen || s.p7PathOpen || s.p7RoomUI.Open ||
		(s.hints != nil && s.hints.pairing) ||
		(s.remote != nil && s.remote.confirm && s.remote.access != nil) ||
		s.daemonDown != "" || s.shell.upd.confirm || s.crashAsk != nil ||
		(s.firstShowing() && !s.first.away)
}
