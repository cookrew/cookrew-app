package app

import "github.com/egoist/mygo/ui"

// A PHONE'S ROW OF ARTIFACTS (AgentArtifacts.tsx · ArtCell, full-views.css @media 700):
// each a 104×68 card that is its thumb alone (the page's bar names it), its × always
// shown, a touch screen having no hover; three in view, the rest a swipe away.
// Owner 12-10 (S24): the desk's 168-wide cards with a name line and a pin over them
// left two in view and cut the second; then (01:26) three across on any phone, so a
// 360-wide one narrows them to fit three (the console's min(104px, (100% - 20px) / 3)).

// artPhoneCardW is a card's width in a row list w wide: 104, or a third of what is left
// inside its 2px sides and its two 10px gaps when that is narrower.
func artPhoneCardW(list float32) float32 {
	return min(artPhoneW, (list-4-20)/3)
}

// artCellPhone is one artifact in a phone's row: a press pulls it out as a float, a
// tap opens it under the transcript, its × asks to remove it.
func (s *Store) artCellPhone(c *ui.Context, k Ink, a *FleetAgent, t thing, cw float32) {
	st := &s.deep.arts
	fl := &st.fl
	pulling := fl.drag.id == t.ID && fl.drag.via == "pull"
	if f := fl.cards[t.ID]; f != nil && !pulling && fl.hot != t.ID && !f.docking {
		return
	}
	// Keyed as it is made: its press (Dragged) is read before its children are.
	cell := ui.Box(c.Key("art-open-"+t.ID)).Size(cw, artPhoneH).Label(t.Title)
	s.artPull(cell, t.ID)
	if fl.floating(t.ID) {
		cell.Children(func() {
			ui.Box(c).Size(cw, artPhoneH).Draw(func(p *ui.Painter, r ui.Rect) {
				p.Fill(r, k.Gold.Alpha(0.12), k.RF(8))
				p.StrokePath(dashedRoundRect(r, 1.5, 8, 6, 4), 1.5, k.Gold)
			})
		})
		return
	}
	on := st.open == t.ID && st.openFor == a.ID
	var still ui.ImageSource
	if t.Kind != "note" {
		still = s.browserStill(t.ID)
	}
	cell.OnClick(func() {
		if fl.pulled == t.ID { // the press that pulled it out is no click
			fl.pulled = ""
			return
		}
		s.p2ToggleAttach(a.ID, t.ID)
	}).Children(func() {
		s.p2BigThumbSized(c, k, t, cw, artPhoneH, still).PassThrough()
		if on { // .zv-fv-art.on > .zv-th::before: the seal along its edge
			ui.Box(c).Absolute().Left(0).Top(0).Size(cw, artPhoneH).Radius(k.R(8)).InsetShadow(0, 0, 0, 2, k.Seal).PassThrough()
		}
		// .zv-fv-art-del: 22 round, 6 in from the card's top right.
		ui.Box(c).Absolute().Right(6).Top(6).Size(22, 22).Radius(k.R(11)).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
			Key("art-del-" + t.ID).Label("Remove " + t.Title).OnClick(func() { s.closing, s.closeErr = t.ID, "" }).Children(func() {
			ui.Text(c, "×").Font(k.mono()).FontSize(13).TextColor(k.Muted)
		})
	})
}
