package app

import (
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE SHELF'S BUTTON GROUP (owner 12-15: 「new note / new browser / new secret /
// remote desktop 都放到SHELF视图，也是按钮组合的形式」). The four makers stood in an
// agent's full-view head; they stand here now, where the room's artifacts are
// listed — and, being the room's, they make room-level cards: a note or browser
// no agent is wired to yet, a secret note whose vault takes the value, and the
// window or screen picker.
//
// The full view keeps its own per-agent makers (stage_arts.go · makeTool).

// shelfTools is the row of makers over the Shelf's list; the desk's panel and a
// phone's Shelf station both draw it.
func (s *Store) shelfTools(c *ui.Context, k Ink, w float32) {
	st := &s.deep.arts
	tool := func(id, icon, label string, onClick func()) {
		b := ui.Box(c).Size(30, 26).Radius(k.R(6)).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			k.Glyph(c, icon, k.Ink, 13)
			ui.Text(c, "+").Font(Mono).FontSize(9).FontWeight(700).TextColor(k.Seal).Absolute().Left(21).Top(2)
		}).Key("shelf-tool-" + id).Label(label).Tooltip(label).OnClick(onClick)
		if st.making != "" {
			b.Opacity(0.45)
		}
	}
	ui.Row(c).Width(w).Gap(6).AlignItems(ui.Center).Children(func() {
		tool("note", "fv-note", "New note", func() { s.makeRoomItem("note") })
		tool("browser", "fv-browser", "New browser", func() { s.makeRoomItem("browser") })
		tool("secret", "fv-secret", "New secret", func() {
			if st.secretOpen && st.secretRoom {
				st.secretOpen, st.secretRoom, st.secretRaw = false, false, ""
				return
			}
			st.secretOpen, st.secretRoom, st.secretRaw = true, true, ""
			st.roomErr = ""
		})
		if s.canShareScreen() {
			tool("desk", "fv-desk", tsw("zoom/ViewTools.tsx", "Remote desktop"), func() { s.openSourcePicker("", true) })
		}
	})
	if st.roomErr != "" {
		ui.Text(c, st.roomErr).Font(Mono).FontSize(10.5).LineHeight(1.3).TextColor(k.Wait).Wrap().Width(w).Key("shelf-error").Label(st.roomErr)
	}
}

// shelfSecret is the Shelf's 🔒+ box: the secret's name alone, as the full view's
// (stage_arts.go · secretMaker); it makes a room-level secret note.
func (s *Store) shelfSecret(c *ui.Context, k Ink, w float32) {
	st := &s.deep.arts
	if !st.secretOpen || !st.secretRoom {
		return
	}
	if c.Shortcut(0, ui.KeyEscape) {
		st.secretOpen, st.secretRoom, st.secretRaw = false, false, ""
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
			s.makeRoomSecret(st.secretRaw)
		}
	}
	ui.Column(c).Width(w).Padding(8).Gap(4).Radius(k.R(8)).Background(k.Paper).
		InsetShadow(0, 0, 0, 1, k.Hair2).Key("shelf-secret-box").Children(func() {
		ui.Row(c).Width(w - 16).Gap(6).AlignItems(ui.Center).Children(func() {
			in := imeTextInputBase(c.Key("shelf-secret-name"), &st.secretRaw).Placeholder("secret name").Font(Mono).FontSize(12).TextColor(k.Ink).
				PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(0).Padding(4, 6).Radius(k.R(4)).InsetShadow(0, 0, 0, 1, k.Hair2).
				Label("The secret's name")
			if in.Submitted() {
				submit()
			}
			mk := ui.Box(c).Height(22).Padding(0, 8).Radius(k.R(4)).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, Caps("MAKE")).Font(Mono).FontSize(9).LetterSpacing(0.7).TextColor(k.Ink)
			}).Key("shelf-secret-make").Label("MAKE")
			if name == "" || st.making != "" {
				mk.Opacity(0.45)
			} else {
				mk.OnClick(submit)
			}
		})
		ui.Text(c, hint).Font(Mono).FontSize(10.5).LineHeight(1.3).TextColor(k.InkSoft)
	})
}

// makeRoomItem stores a new note or browser for the room, wired to no agent yet.
func (s *Store) makeRoomItem(kind string) {
	st := &s.deep.arts
	makers, ok := s.src.(source.Makers)
	if !ok {
		st.roomErr = "This build cannot create a " + kind + "."
		return
	}
	nodes, names := s.nodesOf(kind)
	x, y := nextSpot(nodes)
	pos := map[string]any{"x": x, "y": y}
	name := freeName("New "+kind, names)
	node := map[string]any{"kind": "note", "id": newUUID(), "name": name, "customName": nil, "content": "", "locked": false,
		"position": pos, "size": map[string]any{"width": 280, "height": 220}}
	if kind == "browser" {
		node = map[string]any{"kind": "browser", "id": newUUID(), "name": name, "url": "https://example.com",
			"position": pos, "size": map[string]any{"width": 720, "height": 560}}
	}
	s.addRoomNode(makers, node, kind)
}

// makeRoomSecret stores a note holding the secret's slot; its vault takes the
// value when it is opened. A slot a note already holds is opened, not doubled.
func (s *Store) makeRoomSecret(raw string) {
	st := &s.deep.arts
	slot := secretNameFrom(raw)
	if slot == "" {
		st.roomErr = "A secret is named in letters, digits and dashes: agents type it in a command."
		return
	}
	nodes, names := s.nodesOf("note")
	for _, n := range nodes {
		for _, have := range secretSlotsOf(n.Content) {
			if have != slot {
				continue
			}
			st.secretOpen, st.secretRoom, st.secretRaw = false, false, ""
			s.openItem(n.ID)
			return
		}
	}
	makers, ok := s.src.(source.Makers)
	if !ok {
		st.roomErr = "This build cannot create a secret."
		return
	}
	x, y := nextSpot(nodes)
	note := map[string]any{"kind": "note", "id": newUUID(), "name": freeName(slot, names), "customName": freeName(slot, names),
		"content": secretSlotLine(slot) + "\n", "locked": false,
		"position": map[string]any{"x": x, "y": y}, "size": map[string]any{"width": 280, "height": 220}}
	st.secretOpen, st.secretRoom, st.secretRaw = false, false, ""
	s.addRoomNode(makers, note, "secret")
}

// addRoomNode stores the node, no wiring; a failure is said in the Shelf.
func (s *Store) addRoomNode(makers source.Makers, node map[string]any, what string) {
	st := &s.deep.arts
	st.making, st.roomErr = what, ""
	ctx := s.ctx
	go func() {
		_, err := makers.AddNode(ctx, node)
		msg := ""
		if err != nil {
			msg = "That " + what + " could not be made: Error: " + err.Error()
		}
		s.update(func() { st.making, st.roomErr = "", msg })
	}()
}
