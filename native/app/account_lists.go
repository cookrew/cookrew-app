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
		ui.Column(c).Width(w).Gap(6).Padding(6, 0).Children(func() {
			ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, lit("SeatsTab.tsx", "SERVING")).Font(Mono).FontSize(8.5).TextColor(k.Muted).Width(64)
				ui.Text(c, servingLine(*row)).Font(Sans).FontSize(13).TextColor(k.Ink).Grow(1).Wrap()
				if row.Team == "" {
					ui.Text(c, lit("SeatsTab.tsx", "NOT PUBLISHED")).Font(Mono).FontSize(8.5).TextColor(k.Muted).NoWrap()
				} else {
					slug := row.Slug
					acctBtn(c, k, lit("SeatsTab.tsx", "GRANT A SEAT"), "revoke", false, func() { p.granting, p.grantName = slug, "" })
				}
			})
			if row.Error != "" {
				accountText(c, k, refusalSentence(row.Error, "", status.Username), w)
			}
			if row.Team == "" {
				accountText(c, k, cp("SEATS.UNPUBLISHED"), w)
			}
			if p.granting == row.Slug {
				ui.Row(c).Width(w).Gap(8).Children(func() {
					label := tpl(lit("SeatsTab.tsx", "Grant a seat at ${row.title} by username"), "row.title", row.Title)
					in := accountField(c, k, "grant-"+row.Slug, label, lit("SeatsTab.tsx", "username"), &p.grantName, false, p.busy).Grow(1).AutoFocus()
					if in.Submitted() {
						s.grantSeat(row.Slug)
					}
					acctBtn(c, k, lit("SeatsTab.tsx", "GRANT"), "revoke", p.busy, func() { s.grantSeat(row.Slug) })
				})
			}
			for _, seat := range activeSeats(row.Seats) {
				slug, id := row.Slug, seat.ID
				ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Padding(0, 0, 0, 72).Children(func() {
					ui.Text(c, "@"+seat.Account+" · "+seatSentence(seat)).Font(Sans).FontSize(12.5).TextColor(k.Ink).Grow(1)
					acctBtn(c, k, lit("SeatsTab.tsx", "END"), "revoke", p.busy, func() { s.endSeat(slug, id) }).Label("END @" + seat.Account)
				})
			}
		})
	}
	for _, held := range p.seats.Held {
		ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, lit("SeatsTab.tsx", "SEAT")).Font(Mono).FontSize(8.5).TextColor(k.Muted).Width(64)
			ui.Text(c, heldLine(held.Seat)).Font(Sans).FontSize(13).TextColor(k.Ink).Grow(1)
			s.openTeamButton(c, k, held.Seat.Team)
		})
	}
	if len(p.seats.Serving) == 0 && len(p.seats.Held) == 0 {
		accountHint(c, k, cp("ACCOUNT_COPY.NO_SEATS"), "dim", w)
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
		ui.Column(c).Width(w).Gap(6).Padding(6, 0).Children(func() {
			ui.Row(c).Width(w).Gap(10).AlignItems(ui.Center).Children(func() {
				ui.Box(c).Size(24, 24).Radius(12).Background(k.Gold).Border(2, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					ui.Text(c, row.Initials).Font(Mono).FontSize(8.5).TextColor(k.Ink)
				})
				ui.Column(c).Grow(1).Children(func() {
					ui.Text(c, row.Lead).Font(Sans).FontSize(13).TextColor(k.Ink).Wrap()
					ui.Text(c, row.Detail).Font(Sans).FontSize(11.5).TextColor(k.Muted)
				})
				if row.Chip != "" {
					ui.Text(c, row.Chip).Font(Mono).FontSize(8.5).TextColor(k.Muted).NoWrap()
				}
			})
			if !row.Waiting {
				return
			}
			match := p.matches[row.ID]
			if match == nil {
				match = new(string)
				p.matches[row.ID] = match
			}
			busy := p.rowBusy == row.ID
			ready := isMatchComplete(*match)
			id := row.ID
			ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
				in := accountField(c, k, "match-"+id, row.MatchLabel, row.MatchLabel, match, false, busy).Width(min(w*.45, 220))
				if in.Changed() {
					*match = digitsOnly(*match, 2)
				}
				if in.Submitted() && ready && !busy {
					s.decideRequest(id, "approve")
				}
				acctBtn(c, k, cp("REQUEST_COPY.APPROVE"), "primary", busy || !ready, func() { s.decideRequest(id, "approve") })
				acctBtn(c, k, cp("REQUEST_COPY.DENY"), "revoke", busy, func() { s.decideRequest(id, "deny") })
				acctBtn(c, k, cp("REQUEST_COPY.NOT_ME"), "ghost", busy, func() { s.decideRequest(id, "not-me") })
			})
			if p.rowNote[0] == id {
				accountAlert(c, k, p.rowNote[1], w)
			}
		})
	}
	accountHint(c, k, v3("d11.footer", nil), "dim", w)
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
