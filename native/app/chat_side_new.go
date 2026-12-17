package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A + AT THE RIGHT OF BOTH HEADS (owner 12-15: 「BENCH和SHELF右边都增加 + 表示新建，
// agent即选harness，shelf则选artifact，沿用并统一现有视图」). One grammar under both
// captions: BENCH's + lists the harnesses a new agent can take (the who-picker's
// own rows), SHELF's the artifact kinds the room's makers make.

// chatSideHead is a head line — its caption, and the + at its right. Open, the +
// is an ink pill; pressing it again closes it.
func (s *Store) chatSideHead(c *ui.Context, k Ink, w float32, kind, label string) {
	open := s.chatNew == kind
	bg, fg := ui.Color{}, k.Ink
	bg = k.Paper
	if open {
		bg, fg = k.Ink, k.Card
	}
	ui.Row(c).Width(w).Height(18).AlignItems(ui.Center).Gap(6).Children(func() {
		chatCaption(c, k, label, k.Muted).Grow(1)
		tapFeel(ui.Box(c).Size(18, 18).Radius(k.R(9)).Background(bg).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "+").Font(Mono).FontSize(13).FontWeight(600).LineHeight(1).TextColor(fg)
		}).Key("new-"+kind).Label(map[string]string{"bench": "New agent", "shelf": "New artifact"}[kind]).
			OnClick(func() {
				if open {
					s.chatNew = ""
					return
				}
				s.chatNew = kind
			}), k.Ink, k.R(9))
	})
}

// chatNewAgentRows are BENCH's + rows: a harness each, in the who-picker's form — the
// dashed ring round its glyph. A row makes an agent on that harness.
func (s *Store) chatNewAgentRows(c *ui.Context, k Ink, w float32) {
	if s.chatNew != "bench" {
		return
	}
	s.makerAgentRows(c, k, w, func() { s.chatNew = "" })
}

// makerAgentRows are the harness rows themselves, under a + or in the capsule's agents list;
// done closes whatever held them open.
func (s *Store) makerAgentRows(c *ui.Context, k Ink, w float32, done func()) {
	for _, h := range s.promptHarnesses() {
		h := h
		tapFeel(ui.Row(c).Width(w).Height(30).Gap(7).AlignItems(ui.Center).Padding(0, 3).Radius(k.R(6)).
			Label("New "+h+" agent").OnClick(func() {
			done()
			s.makeAgentOn(h)
		}), k.Ink, k.R(6)).Children(func() {
			ui.Box(c).Size(22, 22).Radius(k.R(11)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				p2DashedRing(c, 22, 1.5, k.Muted).Absolute().Left(0).Top(0)
				if HarnessGlyph(c, h, 15) {
					return
				}
				if f := p2GlyphFace(HarnessOf(h)); f != nil {
					Avatar(c, f, 15)
				} else {
					newFace(c, h, 15)
				}
			})
			ui.Text(c, h).Font(k.face()).FontSize(12).TextColor(k.Ink).SingleLine()
		})
	}
}

// chatNewArtifactRows are SHELF's + rows: the room's makers, one kind each.
func (s *Store) chatNewArtifactRows(c *ui.Context, k Ink, w float32) {
	if s.chatNew != "shelf" {
		return
	}
	s.makerArtifactRows(c, k, w, func() { s.chatNew = "" })
}

// makerArtifactRows are the kind rows themselves, under a + or in the capsule's artifacts list.
func (s *Store) makerArtifactRows(c *ui.Context, k Ink, w float32, done func()) {
	st := &s.deep.arts
	row := func(id, icon, label string, act func()) {
		b := ui.Row(c).Key("shelf-kind-"+id).Width(w).Height(28).Gap(7).AlignItems(ui.Center).Padding(0, 3).Radius(k.R(6)).Label(label)
		if st.making != "" {
			b.Opacity(0.45)
			return
		}
		tapFeel(b.OnClick(func() {
			done()
			act()
		}), k.Ink, k.R(6)).Children(func() {
			ui.Box(c).Size(22, 22).Radius(k.R(6)).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				k.Glyph(c, icon, k.Ink, 13)
			})
			ui.Text(c, label).Font(k.face()).FontSize(12).TextColor(k.Ink).SingleLine()
		})
	}
	row("note", "fv-note", "New note", func() { s.makeRoomItem("note") })
	row("browser", "fv-browser", "New browser", func() { s.makeRoomItem("browser") })
	row("secret", "fv-secret", "New secret", func() {
		st.secretOpen, st.secretRoom, st.secretRaw = true, true, ""
		st.roomErr = ""
	})
	if s.canShareScreen() {
		row("desk", "fv-desk", tsw("zoom/ViewTools.tsx", "Remote desktop"), func() { s.openSourcePicker("", true) })
	}
	if st.roomErr != "" {
		ui.Text(c, st.roomErr).Font(Mono).FontSize(10.5).LineHeight(1.3).TextColor(k.Wait).Wrap().Width(w).Key("shelf-error").Label(st.roomErr)
	}
}

// makeAgentOn makes a new agent on harness, with no words: the Mac names it (autoName)
// and a first prompt can follow.
func (s *Store) makeAgentOn(harness string) {
	makers, ok := s.src.(source.Makers)
	if !ok {
		s.promptError("This build cannot create an agent.")
		return
	}
	var cards []Card
	if s.Workspace != nil {
		cards = s.Workspace.Nodes
	}
	x, y := nextSpot(cards)
	opts := map[string]any{"name": "Agent", "preset": harness, "position": map[string]float64{"x": x, "y": y},
		"orch": false, "autoName": true}
	if tune := offeredPick(s.pr.tunes[harness], s.offerOf(harness), s.promptGateway()); tune != (LaunchTune{}) {
		opts["tune"] = tune
	}
	s.pr.busy, s.pr.err = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		res, err := makers.CreateTerminal(ctx, opts)
		var made struct {
			ID string `json:"id"`
		}
		if err == nil {
			json.Unmarshal(res, &made)
		}
		s.update(func() {
			s.pr.busy = false
			if err != nil {
				s.promptError("That agent could not be made: " + err.Error())
				return
			}
			s.leaveToast("New "+harness+" agent", "")
			if made.ID != "" {
				s.pr.standIn, s.pr.standAt = made.ID, s.promptViewKey()
				// Its full view opens once the fleet has it (media_open.go · openMadeCard).
				st := &s.deep.arts
				st.openingAgent, st.openingAt, st.opening, st.openingFull = made.ID, time.Now(), "", false
			}
		})
	}()
}
