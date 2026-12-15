package app

import (
	"encoding/json"
	"time"

	"github.com/egoist/mygo/ui"
)

// WHAT THIS CARD IS ON (TerminalOverlay.tsx · popout-session): a placed orch
// card is a line into a session at someone else's app, bought once at
// admission, and its full view says so in one dim line over the transcript —
// when it was opened, what it cost, whose machine it runs at.
// styles.css · .popout-session: 5 12 6 in on the second paper, a soft rule
// under it (--line-soft), 10.5px/1.45 mono in the muted ink; THIS SESSION in 7px capitals,
// the separators in the soft rule's colour.

type p2Served struct {
	Slug     string  `json:"slug"`
	OpenedAt float64 `json:"openedAt"`
	Paid     *struct {
		Price string `json:"price"`
		Asset string `json:"asset"`
	} `json:"paid"`
}

// p2ServedOf is the card's servedSession, when it is one.
func (s *Store) p2ServedOf(id string) *p2Served {
	n := s.itemCard(id)
	if n == nil || len(n.ServedSession) == 0 || string(n.ServedSession) == "null" {
		return nil
	}
	var sv p2Served
	if json.Unmarshal(n.ServedSession, &sv) != nil || sv.Slug == "" {
		return nil
	}
	return &sv
}

// p2OpenedLabel is TerminalOverlay.tsx · openedLabel: "today 06:24 PM", or "Nov 20 06:24 PM".
func p2OpenedLabel(at float64, now time.Time) string {
	when := time.UnixMilli(int64(at)).Local()
	now = now.Local()
	if when.Year() == now.Year() && when.YearDay() == now.YearDay() {
		return "today " + when.Format("03:04 PM")
	}
	return when.Format("Jan 2") + " " + when.Format("03:04 PM")
}

// p2ServedH is the line's height: 5 + 15.225 + 6 and the 1px rule.
const p2ServedH = 27.2

// p2ServedLine draws the line w wide; the body starts p2ServedH under it.
func (s *Store) p2ServedLine(c *ui.Context, k Ink, sv *p2Served, w float32) ui.Element {
	cost := "free — this team charges nothing"
	if sv.Paid != nil {
		cost = "paid " + sv.Paid.Price + " " + sv.Paid.Asset + " once, at the start"
	}
	word := func(t string) {
		ui.Text(c, t).Font(k.mono()).FontSize(10.5).LineHeight(1.45).TextColor(k.Muted).NoWrap().Translate(0, -1) // MyGo sets mono a pixel low
	}
	sep := func() {
		ui.Text(c, "·").Font(k.mono()).FontSize(10.5).LineHeight(1.45).TextColor(k.Hair2).NoWrap().Translate(0, -1)
	}
	return ui.Row(c).Size(w, p2ServedH).Padding(5, 12, 6, 12).Gap(6).AlignItems(ui.End).Background(k.Paper2).
		Radius(k.R(12), k.R(12), 0, 0).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2).Label("This session").Children(func() {
		// .k: 7px capitals at .07em in the dim ink, on the line's baseline.
		ui.Text(c, k.caps("THIS SESSION")).Font(k.mono()).FontSize(7).LetterSpacing(k.track(0.49)).TextColor(k.Dim).NoWrap().Margin(0, 0, 2, 0).Translate(0, -1)
		word("opened " + p2OpenedLabel(sv.OpenedAt, time.Now()))
		sep()
		word(cost)
		sep()
		word("runs at @" + sv.Slug)
	})
}
