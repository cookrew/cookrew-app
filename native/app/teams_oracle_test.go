package app

import (
	"fmt"
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

func longWords(r *rand.Rand) string {
	var b strings.Builder
	for b.Len() < 60+r.IntN(240) {
		b.WriteString(pick(r, awkward))
		b.WriteString(pick(r, []string{" ", "\n", "", "\u2028", "\u00a0"}))
	}
	return b.String()
}

func TestTeamLogicMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(12, 3))
	var cases []teamsCase
	for i := 0; i < 600; i++ {
		rec := source.TurnRecord{Index: i}
		switch r.IntN(4) {
		case 0:
			rec.Title = longWords(r)
		case 1:
			rec.Prompt = longWords(r)
		case 2:
			rec.Prompt = pick(r, awkward)
		}
		cases = append(cases, teamsCase{call: oracleCall{"conclusion", []any{rec}}, ours: conclusion(rec)})
	}
	now := 1.7e12
	var teams []source.TeamMeta
	var held []heldSeatRow
	for i := 0; i < 300; i++ {
		tm := source.TeamMeta{Name: pick(r, awkward) + fmt.Sprint(i), SavedAt: float64(r.IntN(5)), NodeCount: r.IntN(3), TerminalCount: r.IntN(3)}
		teams = append(teams, tm)
		cases = append(cases, teamsCase{call: oracleCall{"yoursLine", []any{tm}}, ours: yoursLine(tm)})
		seat := heldSeat{ID: fmt.Sprint("s", i), Team: "@" + pick(r, awkward) + "/t", Source: pick(r, []string{"bought", "granted"}), CreatedAt: float64(r.IntN(4))}
		if r.IntN(2) == 0 {
			seat.By = pick(r, []string{"ann", "İlke", "团"})
		}
		if r.IntN(4) == 0 {
			seat.EndedAt = new(float64)
		}
		if r.IntN(3) == 0 {
			e := now + float64(r.IntN(3)-1)
			seat.ExpiresAt = &e
		}
		row := heldSeatRow{seat}
		held = append(held, row)
		cases = append(cases,
			teamsCase{call: oracleCall{"heldState", []any{row, now}}, ours: heldState(row, now)},
			teamsCase{call: oracleCall{"heldLine", []any{row, now}}, ours: importHeldLine(row, now)})
		if i%30 == 29 {
			cases = append(cases, teamsCase{call: oracleCall{"shelvesOf", []any{teams, map[string]any{"held": held}}}, ours: shelvesOf(teams, held)})
			teams, held = nil, nil
		}
	}
	checkTeams(t, cases)
}

func idsOf[T any](xs []T, id func(T) string) []string {
	out := []string{}
	for _, x := range xs {
		out = append(out, id(x))
	}
	return out
}

func TestNewThingLogicMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(12, 4))
	var cases []teamsCase
	for i := 0; i < 300; i++ {
		var s *string
		if r.IntN(5) > 0 {
			v := pick(r, []string{"\x00a\x7f b\u0085", "  ", longWords(r), "😀" + strings.Repeat("x", 199) + "😀", pick(r, awkward)})
			s = &v
		}
		cases = append(cases, teamsCase{call: oracleCall{"shownSentence", []any{s}}, ours: shownSentence(s)})
		name := pick(r, awkward)
		cases = append(cases,
			teamsCase{call: oracleCall{"ended", []any{name}}, ours: sandboxEnded(name)},
			teamsCase{call: oracleCall{"alreadyEnded", []any{name}}, ours: sandboxAlreadyEnded(name)},
			teamsCase{call: oracleCall{"free", []any{i % 7, 7}}, ours: sandboxFree(i%7, 7)})

		offers := []providerOffer{}
		for j := r.IntN(4); j > 0; j-- {
			p := providerOffer{Account: "a", DeviceID: fmt.Sprint("d", j), Name: pick(r, []string{"Cookrew Cloud", "Acme", "İ\x01x", ""}), Official: r.IntN(3) > 0, Online: r.IntN(2) == 0}
			if r.IntN(3) > 0 {
				p.Sandboxes = &struct {
					Capacity   int     `json:"capacity"`
					Free       int     `json:"free"`
					LifetimeMs float64 `json:"lifetimeMs"`
				}{Capacity: 5, Free: r.IntN(3)}
			}
			offers = append(offers, p)
		}
		cases = append(cases, teamsCase{call: oracleCall{"offeredProviders", []any{offers}}, ours: idsOf(offeredProviders(offers), func(p providerOffer) string { return p.DeviceID })})
		opt := deviceSourceOptions{Surface: pick(r, []string{"console", "desktop"}), Username: pick(r, []string{"", "bob", "İlkay", "中\x02"}), Watch: r.IntN(2) == 0}
		offer := pickOffer(offeredProviders(offers))
		problem := pick(r, []string{"", "", "Nope 🙅"})
		loading := r.IntN(4) == 0
		type src struct{ ID, Name, Meta, Icon, Consequence, Primary, Refusal string }
		var ours []src
		for _, s := range deviceSources(opt, offer, problem, loading) {
			ours = append(ours, src{s.ID, s.Name, s.Meta, "icon:" + s.Icon, s.Consequence, s.Primary, s.Refusal})
		}
		optJS := map[string]any{"surface": opt.Surface, "username": nilIfEmpty(opt.Username), "watch": opt.Watch}
		cases = append(cases, teamsCase{call: oracleCall{"deviceSources", []any{optJS, offer, nilIfEmpty(problem), loading}}, ours: ours})

		orders := []sandboxOrder{}
		var machines, dismissed []string
		for j := r.IntN(5); j > 0; j-- {
			o := sandboxOrder{ID: fmt.Sprint("o", j), Name: "n", State: pick(r, []string{"queued", "ready", "ended", "failed", "ending"})}
			if r.IntN(2) == 0 {
				o.DeviceID = strp(fmt.Sprint("m", j))
				if r.IntN(2) == 0 {
					machines = append(machines, *o.DeviceID)
				}
			}
			if r.IntN(4) == 0 {
				dismissed = append(dismissed, o.ID)
			}
			orders = append(orders, o)
		}
		state := map[string]any{"orders": orders, "dismissed": append([]string{}, dismissed...)}
		cases = append(cases, teamsCase{call: oracleCall{"pendingSandboxes", []any{state, append([]string{}, machines...)}},
			ours: idsOf(pendingSandboxes(orders, dismissed, machines), func(o sandboxOrder) string { return o.ID })})
	}
	checkTeams(t, cases)
}
