package app

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// SeatsTab.tsx and RequestsTab.tsx.

func (s *Store) accountSeatsView(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	if p.trip {
		accountHint(c, k, cp("PROVIDER_COPY.WAITING"), "dim", w)
		acctBtn(c, k, lit("ProviderButtons.tsx", "CANCEL"), "ghost", false, s.cancelAccountBrowser)
	}
	for i := range p.seats.Serving {
		row := &p.seats.Serving[i]
		// The li is a wrapped flex with a 10 gap: the line, then whatever follows
		// (a refusal, the grant field, the seats) takes its own line under it.
		// The empty .cr-acct-seats still holds its 4 above the line (MyGo has no
		// margin collapse to leave it out), so the padding carries it.
		bottom := float32(9)
		if len(activeSeats(row.Seats)) == 0 {
			bottom = 13
		}
		ui.Column(c).Width(w).Padding(9, 0, bottom, 0).Gap(10).Children(func() {
			p1RowHead(c, k, w, lit("SeatsTab.tsx", "SERVING"), servingLine(*row), func() {
				if row.Team == "" {
					p1State(c, k, lit("SeatsTab.tsx", "NOT PUBLISHED"), false)
					return
				}
				slug := row.Slug
				p1Btn(c, k, lit("SeatsTab.tsx", "GRANT A SEAT"), "actBold", false, func() { p.granting, p.grantName = slug, "" })
			})
			if row.Error != "" {
				p1Sub(c, k, refusalSentence(row.Error, "", status.Username))
			}
			if row.Team == "" {
				p1Sub(c, k, cp("SEATS.UNPUBLISHED"))
			}
			if p.granting == row.Slug {
				label := tpl(lit("SeatsTab.tsx", "Grant a seat at ${row.title} by username"), "row.title", row.Title)
				in := accountField(c, k, "grant-"+row.Slug, label, lit("SeatsTab.tsx", "username"), &p.grantName, false, p.busy).Grow(1).AutoFocus()
				if in.Submitted() {
					s.grantSeat(row.Slug)
				}
				ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
					p1Btn(c, k, lit("SeatsTab.tsx", "GRANT"), "actBold", p.busy, func() { s.grantSeat(row.Slug) })
				})
			}
			// .cr-acct-seats: the seats under their team, 4 down, in at the kind's 58.
			seats := activeSeats(row.Seats)
			if len(seats) == 0 {
				_ = seats
			} else {
				ui.Box(c).Width(w).Padding(0, 0, 0, 58).Children(func() {
					for _, seat := range seats {
						slug, id := row.Slug, seat.ID
						ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Padding(4, 0).Children(func() {
							ui.Text(c, "@"+seat.Account+" · "+seatSentence(seat)).Font(Sans).FontSize(12.5).TextColor(k.Ink).Grow(1).SingleLine()
							p1Btn(c, k, lit("SeatsTab.tsx", "END"), "revoke", p.busy, func() { s.endSeat(slug, id) }).Label("END @" + seat.Account)
						})
					}
				})
			}
			ui.Box(c).Width(w).Height(1).Background(k.Hair2)
		})
	}
	for _, held := range p.seats.Held {
		ui.Column(c).Width(w).Padding(9, 0).Children(func() {
			p1RowHead(c, k, w, lit("SeatsTab.tsx", "SEAT"), heldLine(held.Seat), func() {
				s.openTeamButton(c, k, held.Seat.Team)
			})
			ui.Box(c).Width(w).Height(1).Background(k.Hair2)
		})
	}
	if len(p.seats.Serving) == 0 && len(p.seats.Held) == 0 {
		ui.Box(c).Width(w).Padding(9, 0).Children(func() {
			ui.Text(c, cp("ACCOUNT_COPY.NO_SEATS")).Font(Sans).FontSize(13).TextColor(k.Muted)
		})
	}
	accountAlert(c, k, p.problem, w)
}

func (s *Store) grantSeat(slug string) {
	p := s.account.sheet
	name := strings.TrimSpace(p.grantName)
	if name == "" || p.busy {
		return
	}
	p.busy, p.problem = true, ""
	s.accountCall("grantSeat", []any{map[string]string{"slug": slug, "username": name}}, func(data []byte, err error) {
		p.busy = false
		r, err := readReply(data, err)
		switch {
		case err != nil:
			p.problem = problemSentence("SEAT", err)
		case !r.ok():
			p.problem = seatRefusal(r.Reason, r.Message, name)
		default:
			p.granting, p.grantName = "", ""
			s.refreshTeamSeats(slug)
		}
	})
}

func (s *Store) endSeat(slug, id string) {
	p, status := s.account.sheet, s.account.status
	p.busy, p.problem, p.trip = true, "", status.Passwordless
	s.accountCall("endSeat", []any{map[string]string{"slug": slug, "id": id}}, func(data []byte, err error) {
		p.busy, p.trip = false, false
		r, err := readReply(data, err)
		switch {
		case err != nil:
		case !r.ok():
			if r.Reason != "cancelled" {
				p.problem = seatRefusal(r.Reason, r.Message, status.Username)
			}
		default:
			s.refreshTeamSeats(slug)
		}
	})
}

// refreshTeamSeats redraws ONE team after a grant or an END (account:teamSeats).
func (s *Store) refreshTeamSeats(slug string) {
	p := s.account.sheet
	s.accountCall("teamSeats", []any{slug}, func(data []byte, err error) {
		r, err := readReply(data, err)
		if err != nil || !r.ok() {
			return
		}
		var seats []accountSeat
		if json.Unmarshal(r.Value, &seats) != nil {
			return
		}
		for i := range p.seats.Serving {
			if p.seats.Serving[i].Slug == slug {
				p.seats.Serving[i].Seats, p.seats.Serving[i].Error = seats, ""
			}
		}
	})
}

func (s *Store) accountRequestsView(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	c.After(time.Second) // the rows' "ago" ticks, as RequestsTab's interval does
	rows := queueRows(p.requests, status.Username, time.Now().UnixMilli())
	if len(rows) == 0 {
		accountText(c, k, v3("d11.empty", nil), w)
	}
	for _, row := range rows {
		s.requestRow(c, k, w, row)
	}
	ui.Box(c).Margin(10, 0, 0, 0).Width(w).Children(func() {
		ui.Text(c, v3("d11.footer", nil)).Font(Sans).FontSize(11).LineHeight(1.27).TextColor(k.Muted).Wrap().Width(w)
	})
}

func digitsOnly(s string, limit int) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' && b.Len() < limit {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func (s *Store) decideRequest(id, action string) {
	p, status := s.account.sheet, s.account.status
	if p.rowBusy != "" {
		return
	}
	input := map[string]string{"id": id, "action": action}
	if m := p.matches[id]; m != nil && *m != "" {
		input["match"] = *m
	}
	p.rowBusy, p.rowNote = id, [2]string{}
	s.accountCall("decideRequest", []any{input}, func(data []byte, err error) {
		p.rowBusy = ""
		r, err := readReply(data, err)
		reload := func() {
			s.accountCall("requests", nil, func(data []byte, err error) {
				var q accountQueue
				if err == nil && json.Unmarshal(data, &q) == nil {
					p.requests = q
				}
			})
		}
		switch {
		case err != nil:
			p.rowNote = [2]string{id, problemSentence("DECIDE", err)}
		case r.ok():
			*p.matches[id] = ""
			s.refreshAccount()
			reload()
		case r.Reason == "bad_match":
			left := 0
			if r.TriesLeft != nil {
				left = *r.TriesLeft
			}
			*p.matches[id] = ""
			p.rowNote = [2]string{id, badMatchNote(left, r.Message)}
			if left <= 0 {
				reload()
			}
		default:
			p.rowNote = [2]string{id, refusalSentence(r.Reason, r.Message, status.Username)}
		}
	})
}
