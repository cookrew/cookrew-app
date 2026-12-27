package app

import (
	"github.com/egoist/mygo/ui"
)

// RequestsTab.tsx's row: .cr-acct-device.cr-acct-request-row — the note's
// amber ground and 4px amber-deep edge, 10/12 in — an avatar, the sentence
// with its .gs-sub detail under it, the number field across the row, then the
// verbs; a row that is over drops the ground and says so in a chip.
func (s *Store) requestRow(c *ui.Context, k Ink, w float32, row requestRow) {
	p := s.account.sheet
	busy := p.rowBusy == row.ID
	match := p.matches[row.ID]
	if match == nil {
		match = new(string)
		p.matches[row.ID] = match
	}
	ready := isMatchComplete(*match)

	ground, edge := k.GoldSoft, k.SealText
	if !row.Waiting {
		ground, edge = ui.Transparent, k.Hair2
	}
	inner := w - 28 // 12 either side, and the 4px edge
	// border-left 4 in a wrapped flex: the edge is the ground's inset bar, so it
	// runs the row's whole height whatever the row's lines do.
	ui.Column(c).Width(w).Padding(10, 12, 10, 16).Background(ground).InsetShadow(4, 0, 0, 0, edge).Children(func() {
		{
			// The row is a wrap: whatever does not fit above (the field, the
			// verbs, a refusal) takes the next line, as it does there.
			ui.Column(c).Width(inner).Gap(10).Children(func() {
				// The sentence has what the initials and the chip leave: at the row's whole width it pushed
				// the chip out of the sheet.
				said := inner - 34
				if row.Chip != "" {
					said -= wordsWidth(c, row.Chip, Mono, 8, 0) + .48*float32(len(row.Chip)) + 12
				}
				ui.Row(c).Width(inner).MinHeight(32).Gap(10).AlignItems(ui.Center).Children(func() {
					// .cr-acct-avatar.cr-acct-claimed, 24: the initials, no face picture.
					ui.Box(c).Size(24, 24).Radius(k.R(12)).Background(k.Gold).Border(2, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
						ui.Text(c, row.Initials).Font(Mono).FontSize(8.5).LetterSpacing(.34).TextColor(k.OnGold)
					})
					ui.Column(c).Grow(1).Shrink(1).MinWidth(0).MinHeight(32).Children(func() {
						ui.Text(c, row.Lead).Font(Sans).FontSize(13).LineHeight(1.3).TextColor(k.Ink).Wrap().Width(max(60, said))
						ui.Text(c, row.Detail).Font(Sans).FontSize(12).LineHeight(1.25).TextColor(k.InkSoft).Wrap().Width(max(60, said))
					})
					if row.Chip != "" {
						ui.Text(c, row.Chip).Font(Mono).FontSize(8).LetterSpacing(.48).TextColor(k.Muted).NoWrap().Shrink(0)
					}
				})
				if !row.Waiting {
					return
				}
				in := imeTextInputBase(c.Key("match-"+row.ID), match).Label(row.MatchLabel).Placeholder(row.MatchLabel).
					Height(36).Width(inner).Padding(0, 11).Font(Mono).FontSize(12).LetterSpacing(2.16).
					TextAlign(ui.Center).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(k.R(8)).Disabled(busy)
				if in.Changed() {
					*match = digitsOnly(*match, 2)
				}
				if in.Submitted() && ready && !busy {
					s.decideRequest(row.ID, "approve")
				}
				id := row.ID
				ui.Row(c).Width(inner).Gap(8).AlignItems(ui.Center).Children(func() {
					p1Btn(c, k, cp("REQUEST_COPY.APPROVE"), "primary", busy || !ready, func() { s.decideRequest(id, "approve") })
					p1Btn(c, k, cp("REQUEST_COPY.DENY"), "revoke", busy, func() { s.decideRequest(id, "deny") })
					p1Btn(c, k, cp("REQUEST_COPY.NOT_ME"), "ghost", busy, func() { s.decideRequest(id, "not-me") })
				})
				if p.rowNote[0] == id {
					// .cr-acct-rownote: a refused answer belongs to its row.
					ui.Box(c).Width(inner).Margin(6, 0, 0, 0).Padding(6, 9).Border(1, routeRose).Background(ui.RGB(220, 38, 38).Alpha(.06)).Children(func() {
						ui.Text(c, p.rowNote[1]).Font(Mono).FontSize(11).TextColor(k.legible(routeRose)).Wrap().Width(inner - 18)
					})
				}
			})
		}
	})
	ui.Box(c).Width(w).Height(1).Background(k.Hair2)
}
