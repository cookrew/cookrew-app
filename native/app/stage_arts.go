package app

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The agent's artifacts on its sheet (stage/AgentArtifacts.tsx,
// artifacts-shown.ts, stage/SecretMaker.tsx, zoom/make-card.ts ·
// makeItemFor, makeSecretFor, full-views.css · .zv-fv-arts): a column on the
// sheet's right under "artifacts", each browser and note its thumbnail, ×N
// when others share it, its × asking to remove it; the head's NOTE+,
// BROWSER+ and 🔒+ make one wired to this agent, named after it. An agent
// with none draws no column.

type artsState struct {
	hidden     bool // one switch for every agent's sheet
	making     string
	err        string
	errAgent   string
	secretOpen bool
	secretRaw  string
	// open is the artifact shown under openFor's transcript (attach-view.ts · AttachPanel); cut is the
	// transcript's height while it shows (P2).
	open, openFor string
	cut           float32
	// fl is the cards floating over the transcript (arts_float.go).
	fl artFloats
	// railFront is the pinned browser tapped live in the Agents view's rail (pin.go · railSections), "" for the first.
	railFront string
	// pinErr is why the Mac refused pinErrFor's pin, for its own full view to say (item.go).
	pinErr, pinErrFor string
	// opening is a browser card made for a file (media_open.go), opened once the workspace has it.
	opening   string
	openingAt time.Time
}

// artsW is the column's width: flex 0 0 196px, but a flex item is no narrower than its
// content — the 168 thumbnail, the list's 2+8 and the column's 6+16 make 200.
const artsW = 200.0

// artsOf is the agent's own browsers and notes, as the thumbs draw them, with who else holds each.
func (s *Store) artsOf(a *FleetAgent) []thing {
	ws := s.openWorkspace()
	if ws == nil {
		return nil
	}
	_, things := itemsOf(ws, s.canvasOrder(ws))
	// Newest wire first (terminal-attachments.ts walks the connections from the end);
	// the fleet lists them in connection order.
	var out []thing
	for i := len(a.Attachments) - 1; i >= 0; i-- {
		if got, ok := things[a.Attachments[i].ID]; ok {
			out = append(out, got)
		}
	}
	return out
}

// artsWidth is the column's room on the sheet: none without artifacts, its head alone when hidden.
func (s *Store) artsWidth(a *FleetAgent) float32 {
	switch {
	case len(s.artsOf(a)) == 0:
		return 0
	case s.deep.arts.hidden:
		return 130
	}
	return artsW
}

// ON A PHONE THE ARTIFACTS ARE A ROW UNDER THE TRANSCRIPT (full-views.css @media 700:
// .zv-fv-body column, .zv-fv-arts-list a row that scrolls across). Owner 12-09, S24: the
// desk's 200-wide column left the transcript one letter wide.
const artsPhoneW = 700

// artsRowH is the row's height on a phone: none without artifacts, its head alone when
// hidden (8 over, the 16 head, 4 under), else the head, 8, and the cards that scroll across.
func (s *Store) artsRowH(a *FleetAgent) float32 {
	switch {
	case len(s.artsOf(a)) == 0:
		return 0
	case s.deep.arts.hidden:
		return 8 + 16 + 4
	}
	return 8 + 16 + 8 + 2 + artPhoneH + 8 + 4
}

// agentArtifacts draws the column at x, y, w×h; row is a phone's row (artsRowH).
func (s *Store) agentArtifacts(c *ui.Context, k Ink, a *FleetAgent, x, y, w, h float32, row ...bool) {
	across := len(row) > 0 && row[0]
	st := &s.deep.arts
	arts := s.artsOf(a)
	if st.errAgent != a.ID {
		st.err = ""
	}
	if len(arts) == 0 {
		if st.err != "" {
			ui.Text(c, st.err).Font(k.mono()).FontSize(11).LineHeight(1.3).TextColor(k.Wait).Wrap().Width(240).Absolute().Right(20).Top(y + 6).Key("arts-error").Label(st.err)
		}
		return
	}
	ws := s.openWorkspace()
	byID := map[string]FleetAgent{}
	if ws != nil {
		for _, ag := range ws.Agents {
			byID[ag.ID] = ag
		}
	}
	pad := [4]float32{18, 16, 12, 6}
	gap := float32(12)
	if across {
		pad, gap = [4]float32{8, 10, 4, 10}, 8
	}
	ui.Column(c).Absolute().Left(x).Top(y).Size(w, h).Padding(pad[0], pad[1], pad[2], pad[3]).Gap(gap).Key("arts").Label(a.Name + "'s artifacts").Children(func() {
		// .zv-fv-arts-toggle: 3 6 3 2 round a 10px line, 16 tall.
		ui.Row(c).Height(16).Gap(6).AlignItems(ui.Center).Padding(0, 6, 0, 2).Radius(k.R(6)).Key("arts-toggle").
			Label(map[bool]string{true: "Show the artifacts", false: "Hide the artifacts"}[st.hidden]).
			OnClick(func() { st.hidden = !st.hidden }).Children(func() {
			ui.Box(c).Size(8, 8).Draw(func(p *ui.Painter, r ui.Rect) {
				// The caret points down while the thumbnails show, right while hidden.
				path := new(ui.Path).MoveTo(r.X, r.Y+1.5).LineTo(r.X+8, r.Y+1.5).LineTo(r.X+4, r.Y+6.5).Close()
				if st.hidden {
					path = new(ui.Path).MoveTo(r.X+1.5, r.Y).LineTo(r.X+6.5, r.Y+4).LineTo(r.X+1.5, r.Y+8).Close()
				}
				p.FillPath(path, k.InkSoft)
			})
			// .zv-fv-arts-head: 10px/1, .14em.
			ui.Text(c, k.caps("ARTIFACTS")).Font(k.mono()).FontSize(10).LineHeight(1).LetterSpacing(k.track(1.4)).TextColor(k.InkSoft)
			ui.Text(c, itoa(len(arts))).Font(k.mono()).FontSize(10).LineHeight(1).TextColor(k.Ink)
		})
		if st.err != "" {
			ui.Text(c, st.err).Font(k.mono()).FontSize(11).LineHeight(1.3).TextColor(k.Wait).Wrap().Width(w - 22)
		}
		if st.hidden {
			return
		}
		if across {
			ui.ScrollHorizontal(c).Width(w - 20).Height(2 + artPhoneH + 8).Key("arts-list").Children(func() {
				cw := artPhoneCardW(w - 20)
				ui.Row(c).Padding(2, 2, 8, 2).Gap(10).Children(func() {
					for _, t := range arts {
						s.artCellPhone(c, k, a, t, cw)
					}
				})
			})
			return
		}
		ui.Scroll(c).Width(w - 20).Grow(1).Key("arts-list").Children(func() {
			ui.Column(c).Padding(2, 8, 12, 2).Gap(14).Children(func() {
				for _, t := range arts {
					s.artCell(c, k, a, t)
				}
			})
		})
	})
	// A float brought near: the column lit, gold over it and a 2px gold edge at its left (arts_float.go).
	if st.fl.hot != "" {
		ui.Box(c).Absolute().Left(x).Top(y).Size(w, h).Background(k.Gold.Alpha(0.14)).PassThrough().HitTest(p6NoHit).Key("arts-lit").Children(func() {
			ui.Box(c).Absolute().Left(0).Top(0).Size(2, h).Background(k.Gold)
		})
	}
}

// artCellH is a column card's height: its head line, 4, the thumb.
const artCellH = 16 + 4 + 108

// artPhoneW, artPhoneH are a phone's row card (full-views.css @media 700 · .zv-fv-art: 104×68).
const artPhoneW, artPhoneH = 104, 68

// artCell is one artifact in the column, a compact card: its glyph and name on one line over the
// thumb, its × on hover. A press pulls it out as a float (arts_float.go); a click opens it under the
// transcript. While a float of it is near, or being pulled out, its place is a dashed gold slot.
func (s *Store) artCell(c *ui.Context, k Ink, a *FleetAgent, t thing) {
	st := &s.deep.arts
	fl := &st.fl
	pulling := fl.drag.id == t.ID && fl.drag.via == "pull"
	if f := fl.cards[t.ID]; f != nil && !pulling && fl.hot != t.ID && !f.docking {
		return
	}
	title := t.Title
	// Keyed as it is made: its press (Dragged) is read before its children are.
	cell := ui.Box(c.Key("art-open-"+t.ID)).Size(168, artCellH).Label(title)
	s.artPull(cell, t.ID)
	if fl.floating(t.ID) {
		cell.Children(func() {
			ui.Box(c).Size(168, artCellH).Draw(func(p *ui.Painter, r ui.Rect) {
				p.Fill(r, k.Gold.Alpha(0.12), k.RF(8))
				p.StrokePath(dashedRoundRect(r, 1.5, 8, 6, 4), 1.5, k.Gold)
			})
		})
		return
	}
	// Its × shows while the cell is hovered (full-views.css · .zv-fv-art-cell:hover > .zv-fv-art-del).
	hot := cell.Hovered()
	on := st.open == t.ID && st.openFor == a.ID
	cell.OnClick(func() {
		if fl.pulled == t.ID { // the press that pulled it out is no click
			fl.pulled = ""
			return
		}
		s.p2ToggleAttach(a.ID, t.ID)
	}).Children(func() {
		ui.Column(c).Gap(4).Children(func() {
			// The head line: glyph and name, mono 10.5, cut with an ellipsis.
			ui.Row(c).Height(16).Width(168).Gap(5).Padding(0, 2).AlignItems(ui.Center).PassThrough().Children(func() {
				k.CrGlyph(c, t.Kind, k.InkSoft, 11)
				ui.Text(c, title).Font(k.mono()).FontSize(10.5).LineHeight(1).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
			})
			ui.Box(c).Size(168, 108).PassThrough().Children(func() {
				s.p2BigThumb(c, k, t)
				if on { // .zv-fv-art.on > .zv-th::before: the seal along its edge
					ui.Box(c).Absolute().Left(0).Top(0).Size(168, 108).Radius(k.R(8)).InsetShadow(0, 0, 0, 2, k.Seal).PassThrough()
				}
			})
		})
		x := ui.Box(c).Absolute().Right(6).Top(16+4+6).Size(20, 20).Radius(k.R(10)).Background(k.Card).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
			Key("art-del-" + t.ID).Label("Remove " + title).OnClick(func() { s.closing, s.closeErr = t.ID, "" }).Children(func() {
			ui.Text(c, "×").Font(k.mono()).FontSize(12).TextColor(k.Muted)
		})
		if !hot {
			x.Opacity(0)
		}
		// Its pin, left of the ×, always shown. The pin stays visible, unlike the × (owner, 12-06: "按钮也没有的" — a pin found only by hovering is no pin).
		s.pinButton(c, k, "art-pin-"+t.ID, t.ID, title).Absolute().Right(30).Top(16+4+5).Background(k.GlassCard()).Border(1, k.Hair2).Radius(k.R(11))
	})
}

// makeTool is a head button that makes a card for agent a (NOTE+, BROWSER+, 🔒+).
func (s *Store) makeTool(c *ui.Context, k Ink, a *FleetAgent, kind, icon string) {
	st := &s.deep.arts
	title := "New " + kind + " for " + a.Name + " — the crew can read it"
	if kind == "secret" {
		title = "New secret for " + a.Name + " — the value is sealed, the note keeps only its name"
	}
	g := s.geo()
	b := ui.Box(c).Size(g.toolW, g.toolH).Radius(k.R(6)).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		k.Glyph(c, icon, k.Ink, 13)
		ui.Text(c, "+").Font(k.mono()).FontSize(g.plus).FontWeight(700).TextColor(k.Seal).Absolute().Left(g.toolW - 7.4).Top(g.plusTop)
	}).Key("tool-" + icon).Label("New " + kind + " for " + a.Name).Tooltip(title)
	if st.making != "" {
		b.Opacity(0.45)
		return
	}
	switch kind {
	case "secret":
		b.OnClick(func() {
			st.secretOpen = !st.secretOpen
			st.secretRaw = ""
		})
	default:
		b.OnClick(func() { s.makeItemFor(a, kind) })
	}
}

func newUUID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func (s *Store) nodesOf(kind string) ([]Card, []string) {
	if s.Workspace == nil {
		return nil, nil
	}
	var names []string
	for _, n := range s.Workspace.Nodes {
		if n.Kind == kind {
			names = append(names, n.Name)
		}
	}
	return s.Workspace.Nodes, names
}

// makeItemFor stores a note or a browser in the workspace and wires it to a (make-card.ts).
func (s *Store) makeItemFor(a *FleetAgent, kind string) {
	nodes, names := s.nodesOf(kind)
	x, y := nextSpot(nodes)
	pos := map[string]any{"x": x, "y": y}
	node := map[string]any{"kind": "note", "id": newUUID(), "name": freeName(a.Name+" "+kind, names), "customName": nil, "content": "", "locked": false,
		"position": pos, "size": map[string]any{"width": 280, "height": 220}}
	if kind == "browser" {
		node = map[string]any{"kind": "browser", "id": newUUID(), "name": freeName(a.Name+" "+kind, names), "url": "https://example.com",
			"position": pos, "size": map[string]any{"width": 720, "height": 560}}
	}
	s.storeAndWire(a, node, kind, nil)
}

// storeAndWire is the card stored, then given to the agent; done hears whether it was.
func (s *Store) storeAndWire(a *FleetAgent, node map[string]any, what string, done func(bool)) {
	st := &s.deep.arts
	makers, ok1 := s.src.(source.Makers)
	wire, ok2 := s.src.(source.Wiring)
	st.errAgent = a.ID
	if !ok1 || !ok2 {
		st.err = "This build cannot create a " + what + "."
		if done != nil {
			done(false)
		}
		return
	}
	st.making, st.err = what, ""
	agentID, agentName, ctx := a.ID, a.Name, s.ctx
	go func() {
		id, _ := node["id"].(string)
		raw, err := makers.AddNode(ctx, node)
		msg := ""
		if err != nil {
			msg = "That " + what + " could not be made: Error: " + err.Error()
		} else {
			var made struct{ ID string }
			if json.Unmarshal(raw, &made) == nil && made.ID != "" {
				id = made.ID
			}
			if err := wire.ConnectNodes(ctx, agentID, id); err != nil {
				msg = "The " + what + " was made but could not be given to " + agentName + ": Error: " + err.Error()
			}
		}
		s.update(func() {
			st.making = ""
			st.err = msg
			if done != nil {
				done(msg == "")
			}
		})
	}()
}

// makeSecretFor makes a note whose body is the slot `🔒 <name>`, or gives a the note that holds it.
func (s *Store) makeSecretFor(a *FleetAgent, raw string) {
	st := &s.deep.arts
	slot := secretNameFrom(raw)
	st.errAgent = a.ID
	if slot == "" {
		st.err = "A secret is named in letters, digits and dashes: agents type it in a command."
		return
	}
	nodes, names := s.nodesOf("note")
	for _, n := range nodes {
		if n.Kind != "note" {
			continue
		}
		for _, have := range secretSlotsOf(n.Content) {
			if have != slot {
				continue
			}
			wire, ok := s.src.(source.Wiring)
			if !ok {
				st.err = "This build cannot create a secret."
				return
			}
			holder, agentID, agentName, ctx := n, a.ID, a.Name, s.ctx
			st.making = "secret"
			go func() {
				err := wire.ConnectNodes(ctx, agentID, holder.ID)
				s.update(func() {
					st.making = ""
					if err != nil {
						st.err = holder.Name + " holds that secret but could not be given to " + agentName + ": Error: " + err.Error()
						return
					}
					st.secretOpen, st.secretRaw = false, ""
				})
			}()
			return
		}
	}
	name := freeName(slot, names)
	x, y := nextSpot(nodes)
	note := map[string]any{"kind": "note", "id": newUUID(), "name": name, "customName": name, "content": secretSlotLine(slot) + "\n", "locked": false,
		"position": map[string]any{"x": x, "y": y}, "size": map[string]any{"width": 280, "height": 220}}
	s.storeAndWire(a, note, "secret", func(ok bool) {
		if ok {
			st.secretOpen, st.secretRaw = false, ""
		}
	})
}

// secretMaker is 🔒+'s box: the secret's name alone; the value goes into the note's own field next.
func (s *Store) secretMaker(c *ui.Context, k Ink, a *FleetAgent, right, top float32) {
	st := &s.deep.arts
	if !st.secretOpen {
		return
	}
	if c.Shortcut(0, ui.KeyEscape) {
		st.secretOpen, st.secretRaw = false, ""
		return
	}
	name := secretNameFrom(st.secretRaw)
	hint := "agents read it as " + name
	switch {
	case strings.TrimSpace(st.secretRaw) == "":
		hint = "the value goes in next, sealed"
	case name == "":
		hint = "letters, digits and dashes"
	}
	submit := func() {
		if name != "" && st.making == "" {
			s.makeSecretFor(a, st.secretRaw)
		}
	}
	ui.Column(c).Absolute().Right(right).Top(top).Width(240).Padding(8).Gap(4).Radius(k.R(8)).Background(k.Paper).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 6, 18, 0, k.shadow(ui.RGBA(0, 0, 0, 46.0/255))).ZIndex(30).Key("secret-box").OnClick(func() {}).Children(func() {
		ui.Row(c).Width(224).Gap(6).AlignItems(ui.Center).Children(func() {
			in := imeTextInputBase(c.Key("secret-name"), &st.secretRaw).Placeholder("secret name").Font(k.mono()).FontSize(12).TextColor(k.Ink).
				PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(0).Padding(4, 6).Radius(k.R(4)).InsetShadow(0, 0, 0, 1, k.Hair2).
				Label("The secret's name")
			if in.Submitted() {
				submit()
			}
			mk := ui.Box(c).Height(22).Padding(0, 8).Radius(k.R(4)).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, k.caps("MAKE")).Font(k.mono()).FontSize(9).LetterSpacing(k.track(0.7)).TextColor(k.Ink)
			}).Key("secret-make").Label("MAKE")
			if name == "" || st.making != "" {
				mk.Opacity(0.45)
			} else {
				mk.OnClick(submit)
			}
		})
		ui.Text(c, hint).Font(k.mono()).FontSize(10.5).LineHeight(1.3).TextColor(k.InkSoft)
	})
}
