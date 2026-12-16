package app

import (
	"strconv"

	"github.com/egoist/mygo/ui"
)

// A troop's faces (pets.css · .cr-pet) and what fills them.

// petCoin is .cr-pet under the ink skin (ink-theme.css): a hairline ring on the card, a small lift.
func petCoin(c *ui.Context, k Ink, d float32) ui.Element {
	return ui.Box(c).Size(d, d).Radius(k.R(d/2)).Border(1, k.Hair2).Background(k.Card).Shadow(0, 2, 6, 0, k.shadow(k.ShadowSm)).
		AlignItems(ui.Center).Justify(ui.Center)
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
		e = petCoin(c, k, d).Border(1, ui.Hex("#fcd34d")).Background(k.Note).Clip()
	case m.Kind == "browser":
		e = petCoin(c, k, d).Border(1, ui.Hex("#93c5fd")).Clip()
	default:
		e = petCoin(c, k, d)
	}
	tapFeel(e.Label(m.Label).Key("pet-"+t.key+"-"+m.ID).OnClick(func() { t.click(m.ID, onOpen) }), k.Ink, 0)
	if e.Hovered() && !t.tucked && !t.dragging {
		t.hover = m.ID
	} else if t.hover == m.ID {
		t.hover = ""
	}
	if !(group && m.Kind == "") {
		switch {
		case t.hover == m.ID:
			// .named under the ink skin: the soft gold ring and a lift, the face stays put.
			e.Shadow(0, 0, 0, 3, k.shadow(k.GoldSoft)).Shadow(0, 4, 12, 0, k.shadow(k.Shadow))
		case t.open == m.ID:
			// .open: up 3 px, 1.08×, the ring and the lift.
			e.Translate(0, -3).Scale(1.08, 1.08).Shadow(0, 0, 0, 3, k.shadow(k.GoldSoft)).Shadow(0, 4, 12, 0, k.shadow(k.Shadow))
		}
	}
	if m.Mine {
		e.Shadow(0, 0, 0, 2, k.shadow(k.Gold))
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
				MinWidth(17).Height(17).Padding(0, 4).Radius(k.R(9)).Background(k.Ink).TextColor(k.Card).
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
			// .cr-pet-note-face under the ink skin: a note's letter in the serif, a
			// browser's on the item coin's own 22 px seal.
			if it.Kind == "note" {
				ui.Text(c, petNoteLetter(it.Title)).Font(k.face()).FontSize(15).FontWeight(700).TextColor(k.Ink)
				return
			}
			ui.Box(c).Size(22, 22).Radius(k.R(11)).Background(k.Seal).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, petBrowserLetter(it.Title)).Font(k.face()).FontSize(11).FontWeight(700).TextColor(k.OnSeal)
			})
		},
	}
}
