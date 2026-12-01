package app

import (
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The troops' cards and the two troops (AgentPets.tsx, ItemPets.tsx · ItemCard,
// AgentPetCard.tsx), and the state that keeps them.

// petTroops is the two troops a window carries.
type petTroops struct {
	agents, items *petTroop
	prefs         petPrefs
}

func (p *petTroops) ensure() {
	if p.agents == nil {
		p.agents = newPetTroop("right", "cookrew.pets.agents", "agents", p.prefs)
		p.items = newPetTroop("left", "cookrew.pets.items", "artifacts", p.prefs)
	}
}

// petSeatPhase is machine-view.ts · seatPhase: the feed's phase in the board's words.
func petSeatPhase(phase string) (string, bool) {
	switch phase {
	case "idle", "quiet":
		return "quiet", false
	case "thinking", "working":
		return "working", false
	case "replied":
		return "done", true
	case "waiting", "offline", "done", "failed":
		return phase, false
	}
	return "quiet", false
}

// petRowsOf is the open workspace's crew as the troop chooses from it.
func (s *Store) petRowsOf(ws *FleetWorkspace) []petRow {
	var rows []petRow
	for _, a := range ws.Agents {
		phase, unread := petSeatPhase(a.Phase)
		act := s.Activity[a.ID]
		rows = append(rows, petRow{ID: a.ID, Name: a.Name, Preset: a.Harness, Orch: a.Orch, Active: a.Phase != "offline",
			Phase: phase, Unread: unread, LastActivityAt: act.UpdatedAt})
	}
	return rows
}

// agentPetsView is AgentPets.tsx: the crew down the right, in the agents group's form.
func (s *Store) agentPetsView(c *ui.Context, k Ink, vw, vh, bandTop, floor float32, now float64) {
	ws := s.openWorkspace()
	if ws == nil {
		return
	}
	s.pets.ensure()
	shown, more := pickPets(s.petRowsOf(ws), now, petMax(float64(vw)))
	all := append(append([]pet(nil), shown...), more...)
	var members []petMember
	byID := map[string]FleetAgent{}
	for _, a := range ws.Agents {
		byID[a.ID] = a
	}
	for _, p := range all {
		members = append(members, s.agentPetMember(p, false))
	}
	s.pets.agents.view(c, k, vw, vh, bandTop, floor, members, nil, true, len(all), s.openPetFull, func(id string, ctl petControls) {
		if a, ok := byID[id]; ok {
			s.agentPetCard(c, k, a, ctl)
		}
	})
}

// openPetFull is App · zoomToNode: an agent's full view, or a browser's or note's.
func (s *Store) openPetFull(id string) {
	if card := s.itemCard(id); card != nil && (card.Kind == "browser" || card.Kind == "note") {
		s.openItem(id)
		return
	}
	s.openFull(id)
}

// itemPetsView is ItemPets.tsx: the workspace's browsers and notes down the left.
func (s *Store) itemPetsView(c *ui.Context, k Ink, vw, vh, bandTop, floor float32, onStage string, busy []string) {
	if s.Workspace == nil {
		return
	}
	s.pets.ensure()
	owners := s.petOwners()
	crew := map[string]FleetAgent{}
	if ws := s.openWorkspace(); ws != nil {
		for _, a := range ws.Agents {
			crew[a.ID] = a
		}
	}
	// Newest first: the canvas keeps its cards in creation order.
	var ids []string
	faces := map[string]itemFace{}
	nodes := s.Workspace.Nodes
	for i := len(nodes) - 1; i >= 0; i-- {
		if it, ok := itemFaceOf(nodes[i], owners[nodes[i].ID]); ok {
			ids = append(ids, it.ID)
			faces[it.ID] = it
		}
	}
	focus := busy
	if onStage != "" {
		focus = append([]string{onStage}, without(busy, onStage)...)
	}
	shown, more := pickItems(ids, owners, focus, petMax(float64(vw)))
	member := func(id string) petMember { return itemPetMember(faces[id], onStage, false) }
	var ms, mo []petMember
	for _, id := range shown {
		ms = append(ms, member(id))
	}
	for _, id := range more {
		mo = append(mo, member(id))
	}
	s.pets.items.view(c, k, vw, vh, bandTop, floor, ms, mo, false, 0, s.openPetFull, func(id string, ctl petControls) {
		s.itemPetCard(c, k, faces[id], crew, ctl, func(agent string) { ctl.Close(); s.openPetFull(agent) }, "")
	})
}

func without(ids []string, drop string) []string {
	var out []string
	for _, id := range ids {
		if id != drop {
			out = append(out, id)
		}
	}
	return out
}

// petOwners is item id → the agents wired to it (stage-select.ts · ownersOf), from the canvas's cables.
func (s *Store) petOwners() map[string][]string {
	out := map[string][]string{}
	ws := s.openWorkspace()
	if ws == nil {
		return out
	}
	for _, a := range ws.Agents {
		for _, t := range a.Attachments {
			out[t.ID] = append(out[t.ID], a.ID)
		}
	}
	return out
}

// petCardButton is .cr-pet-card-open / -x.
func petCardButton(c *ui.Context, k Ink, word string, w float32) ui.Element {
	b := ui.Box(c).Height(24).Padding(0, 8).Border(1.5, k.Rule).Radius(6).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center)
	if w > 0 {
		b.Width(w).Padding(0)
	}
	return b.Children(func() {
		if word == "×" {
			ui.Text(c, word).Font(Mono).FontSize(16).LineHeight(1).TextColor(k.Ink)
			return
		}
		ui.Text(c, word).Font(Mono).FontSize(8.5).LetterSpacing(0.68).TextColor(k.Ink)
	})
}

// itemPetCard is ItemPets.tsx · ItemCard: its seal and name, the page as a
// big thumbnail, the address or the note's opening lines, and who uses it.
func (s *Store) itemPetCard(c *ui.Context, k Ink, it itemFace, crew map[string]FleetAgent, ctl petControls, onAgent func(string), since string) {
	var users []FleetAgent
	for _, id := range it.Owners {
		if a, ok := crew[id]; ok {
			users = append(users, a)
		}
	}
	ui.Row(c).FillWidth().Gap(9).AlignItems(ui.Center).Children(func() {
		seal := ui.Box(c).Size(26, 26).Radius(13).AlignItems(ui.Center).Justify(ui.Center)
		if it.Kind == "browser" {
			seal.Background(tintOf(it.ID)).Children(func() {
				ui.Text(c, it.Initial).Font(Mono).FontSize(12).FontWeight(700).TextColor(k.Card)
			})
		} else {
			seal.Background(k.Note).Children(func() { ui.Text(c, "¶").Font(Mono).FontSize(13).FontWeight(700).TextColor(k.NoteText) })
		}
		ui.Column(c).Grow(1).MinWidth(0).Gap(2).Children(func() {
			ui.Text(c, it.Title).Font(Mono).FontSize(13.5).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).SingleLine()
			ui.Row(c).Gap(8).Children(func() {
				ui.Text(c, strings.ToUpper(it.Kind)).Font(Mono).FontSize(8).LetterSpacing(0.64).TextColor(k.Muted)
				used := "no agent"
				if len(users) > 0 {
					used = "used by " + strconv.Itoa(len(users))
				}
				ui.Text(c, used).Font(Mono).FontSize(10.5).LineHeight(1).TextColor(k.Muted)
				if since != "" {
					ui.Text(c, since).Font(Mono).FontSize(10.5).LineHeight(1).TextColor(k.Muted)
				}
			})
		})
		open := "Open the note (or click its face again)"
		if it.Kind == "browser" {
			open = "Open the page (or click its face again)"
		}
		petCardButton(c, k, "OPEN", 0).Label("OPEN").Tooltip(open).OnClick(ctl.Open)
		petCardButton(c, k, "×", 24).Label("Close").OnClick(ctl.Close)
	})
	// The page itself, as the navigator draws it (zoom.css · .zv-th), at the card's width.
	inner := float64(min(float32(340), 9999) - 24 - 3)
	var host *string
	if it.Kind == "browser" {
		host = &it.Host
	}
	th := thing{FleetAttachment: FleetAttachment{ID: it.ID, Kind: it.Kind, Title: it.Title, Host: host}}
	s.thumb(c, k, th, cam{S: inner / 168}, nil).Label("Open " + it.Kind + ": " + it.Title).OnClick(ctl.Open)
	if it.Kind == "browser" {
		line := it.Sub
		if line == "" {
			line = "about:blank"
		}
		ui.Text(c, line).Font(Mono).FontSize(11.5).TextColor(k.InkSoft).SingleLine().Tooltip(it.Line)
	} else if body := jsTrim(it.Body); body != "" {
		ui.Text(c, body).Font(Mono).FontSize(12).LineHeight(1.45).TextColor(k.NoteText).Padding(9, 11).Radius(10).Background(k.Note).FillWidth()
	}
	if len(users) > 0 {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, "used by").Font(Serif).FontSize(11.5).Italic().TextColor(k.Muted)
			for _, u := range users[:min(4, len(users))] {
				ui.Row(c).Gap(4).AlignItems(ui.Center).Label("Open " + u.Name).Tooltip("Open " + u.Name).OnClick(func() { onAgent(u.ID) }).Children(func() {
					Avatar(c, FaceOf(u.ID, HarnessOf(u.Harness), InkStatus(u.Phase), u.Orch, "small"), 20)
					ui.Text(c, u.Name).Font(Mono).FontSize(11).TextColor(k.Ink).SingleLine()
				})
			}
			if len(users) > 4 {
				ui.Text(c, "+"+strconv.Itoa(len(users)-4)).Font(Mono).FontSize(11).TextColor(k.Muted)
			}
		})
	}
}

// agentPetCard is the card a troop's face floats (AgentPetCard.tsx). The
// renderer's is the crew's AgentCard; this is its head and latest turn.
func (s *Store) agentPetCard(c *ui.Context, k Ink, a FleetAgent, ctl petControls) {
	status := InkStatus(a.Phase)
	ui.Row(c).FillWidth().Gap(9).AlignItems(ui.Center).Children(func() {
		Avatar(c, FaceOf(a.ID, HarnessOf(a.Harness), status, a.Orch, "small"), 26)
		ui.Column(c).Grow(1).MinWidth(0).Gap(2).Children(func() {
			ui.Text(c, a.Name).Font(Mono).FontSize(13.5).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).SingleLine()
			ui.Text(c, strings.ToUpper(StatusWord(status))).Font(Mono).FontSize(8).LetterSpacing(0.64).TextColor(k.Muted)
		})
		petCardButton(c, k, "OPEN", 0).Label("OPEN").OnClick(ctl.Open)
		petCardButton(c, k, "×", 24).Label("Close").OnClick(ctl.Close)
	})
	turn := TurnViewOf(s.activityOf(a))
	if turn.Latest != nil && jsTrim(turn.Latest.Text) != "" {
		ui.Text(c, turn.Latest.Text).Font(Sans).FontSize(12.5).LineHeight(1.4).TextColor(k.InkSoft).MaxLines(4).FillWidth()
	}
}
