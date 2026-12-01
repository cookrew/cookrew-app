package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

func accountListTitle(c *ui.Context, k Ink, title string) {
	ui.Text(c, Caps(title)).Font(Mono).FontSize(10).LetterSpacing(.8).TextColor(k.Muted)
}

func (s *Store) accountSeatsView(c *ui.Context, k Ink, w float32) {
	p := s.account.sheet
	accountListTitle(c, k, "Teams you're serving")
	if len(p.seats.Serving) == 0 {
		accountText(c, k, "No teams are being served by this desktop.", w)
	}
	for _, team := range p.seats.Serving {
		ui.Column(c).FillWidth().Gap(8).Padding(10).Border(1, k.Hair2).Children(func() {
			accountText(c, k, team.Title, w-22)
			if team.Team == "" {
				accountText(c, k, "This team has no published address.", w-22)
				return
			}
			detail := team.Team
			if team.Access == "paid" && team.PriceUSD != "" {
				detail += " · $" + team.PriceUSD
			}
			accountText(c, k, detail, w-22)
			if team.Error != "" {
				accountText(c, k, "Could not load this team's seats ("+team.Error+").", w-22)
			}
			for _, seat := range team.Seats {
				accountText(c, k, accountSeatLabel("@"+seat.Account, seat), w-22)
				if p.operation == "endSeat" && p.target == seat.ID && p.slug == team.Slug {
					accountText(c, k, "End this person's seat at "+team.Team+"?", w-22)
					ui.Row(c).Gap(8).Wrap().Children(func() {
						routeBtn(c, k, "Cancel", false, p.busy, func() { p.startOperation("", "") })
						routeBtn(c, k, "End seat", true, p.busy, func() {
							s.accountAction("endSeat", s.account.status.Passwordless, map[string]string{"slug": team.Slug, "id": seat.ID})
						})
					})
				} else {
					routeBtn(c, k, "End seat for @"+seat.Account, false, p.busy, func() {
						p.startOperation("endSeat", seat.ID)
						p.slug = team.Slug
					})
				}
			}
			name := accountDraft(p.grantNames, team.Slug)
			accountField(c, k, "grant-"+team.Slug, "Username to grant a seat", name, false, p.busy).FillWidth()
			username := strings.TrimPrefix(strings.TrimSpace(*name), "@")
			routeBtn(c, k, "Grant seat", true, p.busy || username == "", func() {
				s.accountAction("grantSeat", false, map[string]string{"slug": team.Slug, "username": username})
			})
		})
	}
	accountListTitle(c, k, "Seats you hold")
	if len(p.seats.Held) == 0 {
		accountText(c, k, "You don't hold any seats at other teams.", w)
	}
	for _, held := range p.seats.Held {
		accountText(c, k, accountSeatLabel(held.Seat.Team, held.Seat), w)
		routeBtn(c, k, "Copy team address", false, false, func() { c.WriteClipboard(held.Seat.Team) })
	}
}

func accountSeatLabel(name string, seat accountSeat) string {
	label := name
	if seat.Source != "" {
		label += " · " + seat.Source
	}
	if seat.ExpiresAt > 0 {
		label += " · Until " + time.UnixMilli(seat.ExpiresAt).Format("2 Jan 2006")
	}
	return label
}

func accountDraft(values map[string]*string, id string) *string {
	if values[id] == nil {
		values[id] = new(string)
	}
	return values[id]
}

func (s *Store) accountRequestsView(c *ui.Context, k Ink, w float32) {
	p := s.account.sheet
	accountListTitle(c, k, fmt.Sprintf("Pending requests · %d", len(p.requests.Pending)))
	if len(p.requests.Pending) == 0 {
		accountText(c, k, "No devices are waiting to sign in.", w)
	}
	for _, row := range p.requests.Pending {
		ui.Column(c).FillWidth().Gap(8).Padding(10).Border(1, k.Hair2).Children(func() {
			device := row.Device
			if device == "" {
				device = "A device"
			}
			accountText(c, k, device+" wants to sign in.", w-22)
			if row.Address != "" {
				accountText(c, k, row.Address, w-22)
			}
			if row.ExpiresAt > 0 && row.ExpiresAt <= time.Now().UnixMilli() {
				accountText(c, k, "This request expired.", w-22)
				return
			}
			match := accountDraft(p.matches, row.ID)
			accountField(c, k, "match-"+row.ID, "Number shown on the other device", match, false, p.busy).FillWidth()
			value := strings.TrimSpace(*match)
			ready := len(value) == 2 && value[0] >= '1' && value[0] <= '9' && value[1] >= '0' && value[1] <= '9'
			decide := func(action string) {
				fields := map[string]string{"id": row.ID, "action": action}
				if action == "approve" {
					fields["match"] = value
				}
				s.accountAction("decideRequest", s.account.status.Passwordless && action == "not-me", fields)
			}
			ui.Row(c).Gap(8).Wrap().Children(func() {
				routeBtn(c, k, "Approve", true, p.busy || !ready, func() { decide("approve") })
				routeBtn(c, k, "Deny", false, p.busy, func() { decide("deny") })
				routeBtn(c, k, "Not me", false, p.busy, func() { decide("not-me") })
			})
		})
	}
	if len(p.requests.Answered) > 0 {
		accountListTitle(c, k, "Recently answered")
		for _, row := range p.requests.Answered {
			label := "Denied here"
			if row.Outcome == "joined" {
				label = "Approved here"
			}
			accountText(c, k, row.Subject+" · "+label, w)
		}
	}
}

func (s *Store) accountWorkspacesView(c *ui.Context, k Ink, w float32) {
	p := s.account.sheet
	if len(s.List.Workspaces) == 0 {
		accountText(c, k, "No workspaces on this desktop.", w)
	}
	for _, ws := range s.List.Workspaces {
		accountText(c, k, ws.Name, w)
	}
	label := "Make workspaces reachable from my other devices"
	if s.account.status.WorkspacesReachable {
		label = "Stop sharing workspace access with my other devices"
	}
	routeBtn(c, k, label, false, p.busy, func() { s.accountAction("workspacesReachable", false, !s.account.status.WorkspacesReachable) })
}
