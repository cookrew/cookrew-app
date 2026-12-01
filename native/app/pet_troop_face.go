package app

import (
	"strconv"

	"github.com/egoist/mygo/ui"
)

// A troop's faces (pets.css · .cr-pet) and what fills them.

// petCoin is a .cr-pet: a ring d across on the paper.
func petCoin(c *ui.Context, k Ink, d float32) ui.Element {
	return ui.Box(c).Size(d, d).Radius(d/2).Border(2, k.Hair2).Background(k.Paper).AlignItems(ui.Center).Justify(ui.Center)
}

// face is one member: a coin (or, in the agents' strip, the bare 36 px face),
// lifted with a ring when hovered or open, named while the pointer rests on it.
func (t *petTroop) face(c *ui.Context, k Ink, m petMember, group bool, onOpen func(string)) {
	d := float32(38)
	var e ui.Element
	switch {
	case group && m.Kind == "":
		d = 36
		e = ui.Box(c).Size(d, d).AlignItems(ui.Center).Justify(ui.Center)
	case m.Kind == "note":
		e = petCoin(c, k, d).Border(2, ui.Hex("#fcd34d")).Background(k.Note).Clip()
	case m.Kind == "browser":
		e = petCoin(c, k, d).Border(2, ui.Hex("#93c5fd")).Clip()
	default:
		e = petCoin(c, k, d)
	}
	e.Label(m.Label).Key("pet-" + t.key + "-" + m.ID).OnClick(func() { t.click(m.ID, onOpen) })
	if e.Hovered() && !t.tucked && !t.dragging {
		t.hover = m.ID
	} else if t.hover == m.ID {
		t.hover = ""
	}
	if !(group && m.Kind == "") {
		switch {
		case t.hover == m.ID:
			// .named: a ring of the soft gold, the rim darkens, the face stays put (no lift).
			e.Shadow(0, 0, 0, 3, k.GoldSoft).Border(2, k.Rule)
		case t.open == m.ID:
			// .open: up 3 px, 1.08×, the ring.
			e.Translate(0, -3).Scale(1.08, 1.08).Shadow(0, 0, 0, 3, k.GoldSoft)
		}
	}
	if m.Mine {
		e.Shadow(0, 0, 0, 2, k.Gold)
	}
	opacity := float32(1)
	if m.Mood == "asleep" {
		opacity = 0.62
	}
	if m.Dim {
		opacity *= 0.42
	}
	e.Opacity(opacity)
	e.Draw(func(p *ui.Painter, r ui.Rect) {
		t.faces[m.ID] = petBox{float64(r.X), float64(r.Y), float64(r.W), float64(r.H)}
	})
	e.Children(func() {
		inner := float32(28)
		if group && m.Kind == "" {
			inner = 36
		}
		if m.Face != nil {
			m.Face(c, k, inner)
		}
		if hidden := t.hiddenCount; t.tucked && hidden > 0 {
			ui.Text(c, strconv.Itoa(hidden+1)).Font(Mono).FontSize(10).FontWeight(700).LineHeight(1.7).TextAlign(ui.Center).
				MinWidth(17).Height(17).Padding(0, 4).Radius(9).Background(k.Ink).TextColor(k.Card).
				Absolute().Bottom(-4).Right(-6)
		}
	})
}

// ── the agents' troop (AgentPets.tsx) ──

var petMoodWord = map[string]string{"needs": "needs you", "working": "working", "done": "done", "asleep": "resting"}

// agentPetMember is an agent as its face rides: its avatar, its state in words.
func (s *Store) agentPetMember(p pet, dim bool) petMember {
	row := p.Row
	return petMember{
		ID: row.ID, Mood: p.Mood, Dim: dim, Name: row.Name, Label: row.Name + ", " + petMoodWord[p.Mood],
		// AgentPets.tsx · GroupFace: an ink avatar at the small weight, its status the
		// board row's (inkStatusOfRow: a done turn ticks only while unread), moving
		// as the bar's and the crew's faces do. row.Phase is the board's phase, not
		// a feed's: InkStatus would draw every working or done agent at rest.
		Face: func(c *ui.Context, k Ink, size float32) {
			status := p4InkStatusOfRow(row.Phase, row.Unread)
			s.avatarLive(c, FaceOf(row.ID, HarnessOf(row.Preset), status, row.Orch, "small"), size, status, s.p6FaceNow())
		},
	}
}

// ── the browsers' and notes' troop (ItemPets.tsx) ──

// itemPetMember is a browser or note as its face rides: a browser's site
// letter on its seal (no thumbnails here yet), a note's first letter on note paper.
func itemPetMember(it itemFace, onStage string, dim bool) petMember {
	mine := false
	for _, o := range it.Owners {
		if onStage != "" && o == onStage {
			mine = true
		}
	}
	kind := "Browser"
	if it.Kind == "note" {
		kind = "Note"
	}
	return petMember{
		ID: it.ID, Kind: it.Kind, Mine: mine, Dim: dim, Name: it.Title, Label: kind + ": " + it.Title,
		Face: func(c *ui.Context, k Ink, size float32) {
			if it.Kind == "note" {
				ui.Text(c, petNoteLetter(it.Title)).Font(Mono).FontSize(14).FontWeight(700).TextColor(k.NoteText)
				return
			}
			ui.Text(c, petBrowserLetter(it.Title)).Font(Mono).FontSize(14).FontWeight(700).TextColor(k.NoteText)
		},
	}
}
