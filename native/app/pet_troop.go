package app

import (
	"encoding/json"
	"math"
	"strconv"

	"github.com/egoist/mygo/ui"
)

// ONE TROOP OF PETS, WHATEVER IT CARRIES (pets/PetTroop.tsx): round faces in
// a column down a side of the window, the agents on the right, the browsers
// and notes on the left. Rest the pointer on a face and its name slides out;
// click it and its card opens beside it; click it again and it opens in full.
// The grip tucks the troop into one coin, "+N" shows everyone else, a drag
// moves it (and it remembers where). A card stays until a press outside
// (unless it holds a draft), Escape or its ×.
//
// The renderer mounts its troops only off the stage (App.tsx · view !==
// 'stage'), and the stage is its only view: today no troop is on screen. So
// the MyGo window does not draw one either; petTroopView is the troop for
// whoever mounts it (pet_troop_test.go draws it on the demo cast).

// petMember is one face (PetTroop.tsx · TroopMember).
type petMember struct {
	ID    string
	Mood  string // needs, working, done, asleep; "" for an item
	Kind  string // browser or note for an item
	Mine  bool   // an item of the agent on stage
	Dim   bool
	Label string // what a screen reader says
	Name  string // what the face says when a pointer rests on it
	Face  func(c *ui.Context, k Ink, size float32)
}

// petTroop is one troop's state (PetTroop.tsx's useState and its refs).
type petTroop struct {
	side, key, label string
	open, hover      string
	expanded, tucked bool
	page             int
	saved            *petSpot
	draft            string
	dragging, moved  bool
	dragFrom         petSpot
	dragX, dragY     float32
	swallow          bool
	hiddenCount      int               // behind the tucked coin
	faces            map[string]petBox // where each face was drawn, in window DIPs
	card             [2]float32        // the open card's size, as drawn
	box              petBox            // the troop's own box
	store            petPrefs
}

// petPrefs is where a troop remembers its spot and whether it is tucked
// (the renderer's localStorage); a map unless the host gives a lasting one.
type petPrefs interface {
	Get(key string) string
	Set(key, value string)
}

type memPrefs map[string]string

func (m memPrefs) Get(k string) string { return m[k] }
func (m memPrefs) Set(k, value string) { m[k] = value }
func newPetTroop(side, key, label string, store petPrefs) *petTroop {
	if store == nil {
		store = memPrefs{}
	}
	t := &petTroop{side: side, key: key, label: label, faces: map[string]petBox{}, store: store}
	t.tucked = store.Get(key+".tucked") == "1"
	if s, ok := readSpot(store.Get(key + ".spot")); ok {
		t.saved = &s
	}
	return t
}

// petControls is what a card's content may do to its frame (CardControls).
type petControls struct {
	Draft func(text string)
	Open  func()
	Close func()
}

func (t *petTroop) close() {
	t.draft = ""
	t.open = ""
}

// click is a press on a face: a tucked troop comes out; once, its card; again, in full.
func (t *petTroop) click(id string, onOpen func(string)) {
	if t.swallow {
		t.swallow = false
		return
	}
	if t.tucked {
		t.tucked = false
		t.store.Set(t.key+".tucked", "0")
		return
	}
	if petClick(t.open, id) == "full" {
		t.close()
		onOpen(id)
		return
	}
	t.draft = ""
	t.open = id
	t.card = [2]float32{}
}

func (t *petTroop) tuck() {
	if t.swallow {
		t.swallow = false
		return
	}
	t.tucked = !t.tucked
	t.expanded = false
	t.close()
	t.store.Set(t.key+".tucked", map[bool]string{true: "1", false: "0"}[t.tucked])
}

// petTroopView draws a troop over a vw×vh window whose stage ends floor DIPs
// down (the band a card may open in starts at bandTop). members ride on
// screen, more behind "+N"; group is the agents' strip form (no "+N", the
// seal with total after the faces). card draws an open face's card.
func (t *petTroop) view(c *ui.Context, k Ink, vw, vh, bandTop, floor float32, members, more []petMember, group bool, total int,
	onOpen func(string), card func(id string, ctl petControls)) {
	if len(members) == 0 {
		return
	}
	W, H := float64(vw), float64(vh)
	if t.open != "" && c.Shortcut(0, ui.KeyEscape) {
		t.close()
	}
	shown := members
	switch {
	case t.tucked:
		shown = members[:1]
	case group || t.expanded:
		shown = append(append([]petMember(nil), members...), more...)
	}
	home := petHome(H-float64(floor), W)
	spot := home
	if t.saved != nil {
		spot = *t.saved
	}
	t.hiddenCount = len(more)
	if t.tucked {
		t.hiddenCount += len(members) - 1
	}

	// The name tag of the face a pointer rests on: pinned to the window, behind the face.
	// It comes with the hover, which a tap starts as it presses: its place is kept (steady.go).
	tagged := false
	if f, ok := t.faces[t.hover]; ok && t.hover != "" && !t.tucked && !t.dragging {
		if m := findMember(shown, t.hover); m != nil {
			tagged = true
			top, h, left, right := nameTagSpot(f, t.side, W)
			tag := ui.Row(c).Absolute().Top(float32(top)).Height(float32(h)).MaxWidth(220).AlignItems(ui.Center).
				Background(k.Card).Border(2, k.Rule).Radius(k.R(999)).Shadow(0, 4, 12, 0, k.shadow(ui.RGBA(0, 0, 0, 0.16))).ZIndex(54).Clip()
			if right != nil {
				tag.Right(float32(*right)).Padding(0, 26, 0, 12)
			} else {
				tag.Left(float32(*left)).Padding(0, 12, 0, 26)
			}
			tag.Children(func() {
				ui.Text(c, m.Name).Font(Mono).FontSize(12).FontWeight(600).LineHeight(1).TextColor(k.Ink).SingleLine()
			})
		}
	}
	if !tagged {
		steadyGap(c)
	}

	troop := ui.Column(c).Absolute().AlignItems(ui.Center).Gap(6).Padding(4).ZIndex(55).Role(ui.RoleToolbar).Label(t.label).Key("pets-" + t.key)
	if group {
		// .cr-pets.group: 8 apart, and the pill's 1.5px border kept but clear (Chrome draws it 1 at ×1).
		troop.Gap(8).Border(1, ui.Transparent)
	}
	if !group {
		// .cr-pets:not(.right) under the ink skin: paper, a hairline, the soft lift.
		troop.Border(1, k.Hair2).Radius(k.R(999)).Background(k.Card).Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow))
	}
	if t.side == "right" {
		troop.Right(float32(spot.X)).Bottom(float32(spot.Bottom))
	} else {
		troop.Left(float32(spot.X)).Bottom(float32(spot.Bottom))
	}
	troop.Draw(func(p *ui.Painter, r ui.Rect) { t.box = petBox{float64(r.X), float64(r.Y), float64(r.W), float64(r.H)} })
	troop.Children(func() {
		t.grip(c, k, W, H)
		if group {
			ui.Scroll(c).MaxHeight(vh - 240).Children(func() {
				ui.Column(c).AlignItems(ui.Center).Gap(6).Children(func() {
					for _, m := range shown {
						t.face(c, k, m, true, onOpen)
					}
				})
			})
		} else {
			for _, m := range shown {
				t.face(c, k, m, false, onOpen)
			}
		}
		switch {
		case group && !t.tucked:
			// The whole count, in the seal (agents-group.tsx · GroupSeal): never "+N".
			ui.Text(c, strconv.Itoa(total)).Font(Mono).FontSize(11).FontWeight(600).LineHeight(18.0/11).TextAlign(ui.Center).
				MinWidth(18).Height(18).Padding(0, 3).Radius(k.R(2)).Background(k.SealFill).TextColor(k.OnSeal).Tooltip(strconv.Itoa(total) + " agents")
		case !group && !t.tucked && len(more) > 0:
			word, title := "+"+strconv.Itoa(len(more)), strconv.Itoa(len(more))+" more"
			if t.expanded {
				word, title = "–", "Fewer"
			}
			tapFeel(petCoin(c, k, 38).Label(title).Tooltip(title).Key("pets-more-"+t.key).OnClick(func() {
				if t.swallow {
					t.swallow = false
					return
				}
				t.expanded = !t.expanded
			}), k.Ink, 0).Children(func() {
				ui.Text(c, word).Font(Mono).FontSize(11).FontWeight(700).TextColor(k.InkSoft)
			})
		}
	})

	// A press outside the troop and the card closes the card, unless it holds a draft.
	if t.open != "" && card != nil {
		if f, ok := t.faces[t.open]; ok {
			cw := min(float32(340), vw-16)
			if group {
				// The agents' card is AgentCard itself (.cr-pet-card.ag-card): its own 260 × 244 frame,
				// known before it is drawn.
				cw = cardW
				t.card = [2]float32{cardW, cardH}
			}
			left, top := cardPlacement(f, float64(cw), float64(t.card[1]), W, H, t.side, 10, float64(bandTop), float64(floor))
			frame := ui.Column(c).Absolute().Left(float32(left)).Top(float32(top)).Width(cw).ZIndex(56).Role(ui.RoleDialog).Key("pet-card-" + t.open)
			if group {
				frame.Height(cardH)
			} else {
				frame.Gap(8).Padding(10, 12, 12, 12).Background(k.Card).Border(1.5, k.Rule).Radius(k.R(14)).Shadow(0, 10, 30, 0, k.shadow(ui.RGBA(0, 0, 0, 0.22)))
			}
			if t.card[1] == 0 {
				frame.Opacity(0) // unplaced: measured first, as visibility: hidden
			}
			frame.Draw(func(p *ui.Painter, r ui.Rect) {
				if t.card != [2]float32{r.W, r.H} {
					t.card = [2]float32{r.W, r.H}
					p.AnimationFrame()
				}
			})
			id := t.open
			ctl := petControls{Draft: func(s string) { t.draft = s }, Open: func() { t.close(); onOpen(id) }, Close: t.close}
			frame.Children(func() { card(id, ctl) })
			if frame.PressedOutside() && troop.PressedOutside() && jsTrim(t.draft) == "" {
				t.close()
			}
		}
	}
}

func findMember(ms []petMember, id string) *petMember {
	for i := range ms {
		if ms[i].ID == id {
			return &ms[i]
		}
	}
	return nil
}

// grip is the troop's handle: a press tucks it, a drag moves it.
func (t *petTroop) grip(c *ui.Context, k Ink, W, H float64) {
	title := "Tuck the " + t.label + " away (drag to move)"
	label := "Tuck the " + t.label + " away"
	if t.tucked {
		title, label = "Show the "+t.label, "Show the "+t.label
	}
	g := tapFeel(ui.Box(c).Size(30, 14).AlignItems(ui.Center).Justify(ui.Center).Label(label).Tooltip(title).Key("pets-grip-"+t.key).OnClick(t.tuck), k.Ink, 0)
	g.Children(func() {
		ui.Text(c, "⋮⋮").FontSize(11).LetterSpacing(-2).TextColor(k.Muted).Rotate(90)
	})
	t.drag(g, W, H)
}

// drag moves the troop by its grip: past 5 px it is a drag, not a press;
// kept on screen; where it is let go is remembered.
func (t *petTroop) drag(e ui.Element, W, H float64) {
	dx, dy, pressed := e.Dragged()
	switch {
	case pressed && !t.dragging:
		t.dragging, t.moved, t.dragX, t.dragY = true, false, 0, 0
		t.dragFrom = petHome(0, W)
		if t.saved != nil {
			t.dragFrom = *t.saved
		} else {
			t.dragFrom = petSpot{X: t.spotX(W), Bottom: H - (t.box.Top + t.box.Height)}
		}
	case !pressed && t.dragging:
		t.dragging = false
		if t.moved {
			t.swallow = true
			b, _ := json.Marshal(map[string]float64{"x": jsRound(t.saved.X), "bottom": jsRound(t.saved.Bottom)})
			t.store.Set(t.key+".spot", string(b))
		}
	}
	if !t.dragging {
		return
	}
	t.dragX += dx
	t.dragY += dy
	if !t.moved && math.Hypot(float64(t.dragX), float64(t.dragY)) < 5 {
		return
	}
	if !t.moved {
		t.moved, t.hover = true, ""
		t.close()
	}
	x := t.dragFrom.X + float64(t.dragX)
	if t.side == "right" {
		x = t.dragFrom.X - float64(t.dragX)
	}
	s := clampSpot(petSpot{X: x, Bottom: t.dragFrom.Bottom - float64(t.dragY)}, t.box.Width, t.box.Height, W, H)
	t.saved = &s
}

func (t *petTroop) spotX(W float64) float64 {
	if t.side == "right" {
		return W - (t.box.Left + t.box.Width)
	}
	return t.box.Left
}
