package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// The zoom's controls at the foot of the stage (zoom.css · .zv-controls): the
// way back, the stops (devices, workspaces), the two groups of the open
// workspace (artifacts, agents with the faces that want you), and the new
// agent's slot. A pill 46 high, 14 above the stage's foot, centred.

const (
	dockH      = 46
	dockBottom = 14
)

func (s *Store) dock(c *ui.Context, k Ink, stageW, stageH float32) {
	// The other machines' logs are read while a bar is on show (remote-hitl.ts).
	s.m17RemotePump()
	word := func(label string, on bool, stop Stop) {
		bg, fg := ui.Transparent, k.InkSoft
		if on {
			bg, fg = k.Ink, k.Paper
		}
		if stop == StopAgents && s.stop == StopAgents {
			fg = k.Paper // its pill is inked behind it
		}
		ui.Box(c).Height(28).Padding(0, 9).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Radius(999).Children(func() {
			ui.Text(c, Caps(label)).Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(fg).NoWrap()
		}).Key("stop-" + label).Label(label).OnClick(func() { s.goStop(stop) })
	}
	// An agent in the box holds it open over the bar (prompt-fold.ts · boxFold); let go, it may fold.
	if to, _ := s.promptTo(); to != "" {
		s.pr.pinned = true
	} else if s.pr.pinned {
		s.pr.pinned, s.pr.open = false, false
	}
	// The box open takes the bar's place (the renderer's .cr-dock holds the
	// prompt and the bar's own controls give way to it).
	if s.pr.open || s.pr.pinned {
		s.globalPrompt(c, k, float64(stageW), float64(stageH), float64(stageH)-dockH-dockBottom)
		return
	}
	ui.Row(c).Absolute().Bottom(dockBottom).Left(0).Right(0).Justify(ui.Center).Children(func() {
		ui.Row(c).Height(dockH).Padding(0, 6).Gap(10).AlignItems(ui.Center).Background(k.Card).Radius(999).
			InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.Shadow).Children(func() {
			// Back: one stop out.
			ui.Box(c).Size(34, 34).Radius(17).Background(k.Paper).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Text(c, "‹").Font(Serif).FontSize(20).FontWeight(600).TextColor(k.Ink)
			}).Key("zoom-out").Label("Zoom out").OnClick(s.zoomOut)
			ui.Row(c).Gap(2).AlignItems(ui.Center).Children(func() {
				word("devices", s.stop == StopDevices, StopDevices)
				word("workspaces", s.stop == StopWorkspaces, StopWorkspaces)
			})
			// The open workspace's two groups, in one outline.
			ui.Row(c).Height(28).Radius(999).Border(1, k.Hair2).AlignItems(ui.Center).Children(func() {
				word("artifacts", s.stop == StopArtifacts, StopArtifacts)
				s.m17ArtifactStack(c, k)
				ui.Row(c).Height(28).PaddingEnd(4).Gap(6).AlignItems(ui.Center).Radius(999).
					Background(map[bool]ui.Color{true: k.Ink, false: ui.Transparent}[s.stop == StopAgents]).Children(func() {
					word("agents", false, StopAgents)
					s.attentionStack(c, k)
				}).Key("group-agents").OnClick(func() { s.goStop(StopAgents) })
			})
			ui.Box(c).Size(1, 24).Background(k.Hair2)
			// The prompt, folded into the face of whoever the words go to (PromptFace.tsx).
			s.promptFaceView(c, k, "prompt-face")
		})
	})
}

// attentionStack is the faces in the agents group: everyone who wants the
// owner, here first, then the other workspaces' (zoom.css · .zv-group-stack).
// A face opens its card above the bar (m17_bar.go · BarCards.tsx).
func (s *Store) attentionStack(c *ui.Context, k Ink) {
	s.m17.ensure()
	type face struct {
		a      FleetAgent
		where  string // its workspace's name, when not this one's
		isAway bool
	}
	var faces []face
	front := s.frontWorkspace()
	for pass := 0; pass < 2; pass++ {
		for _, ws := range s.localWorkspaces() {
			here := front != nil && ws.ID == front.ID
			if (pass == 0) != here {
				continue
			}
			for _, a := range ws.Agents {
				if a.Phase == "waiting" || a.Phase == "replied" {
					where := ""
					if !here {
						where = ws.Name
					}
					faces = append(faces, face{a, where, !here})
				}
			}
		}
	}
	// Five on a desk, this machine's first, then the other machines' in one
	// order with them (bar-inbox.ts · groupSize; BarRemote.tsx · RemoteAgentFace).
	remote := m17OneOrder(s.m17RemoteAgents())
	if len(faces) > m17GroupSize {
		faces = faces[:m17GroupSize]
	}
	if room := m17GroupSize - len(faces); len(remote) > room {
		remote = remote[:max(0, room)]
	}
	n := len(faces) + len(remote)
	w := float32(24)
	if n > 0 {
		w = 24 + float32(n-1)*14
	}
	// Above the stage's own outside-press veil (stop_crew.go, ZIndex 40): a face
	// stays pressable while a card is up, and a second press goes to its full view.
	ui.Box(c).Size(w, 24).ZIndex(45).Children(func() {
		for i, f := range faces {
			label := f.a.Name + ", " + map[bool]string{true: "needs you", false: "replied"}[f.a.Phase == "waiting"]
			if f.where != "" {
				label += ", in " + f.where
			}
			id := f.a.ID
			away := f.isAway
			el := ui.Box(c).Absolute().Left(float32(i)*14).Top(0).Size(24, 24).Radius(12).Background(k.Paper).Border(1, k.Hair2).
				AlignItems(ui.Center).Justify(ui.Center).Key("face-" + id).Label(label).Tooltip(strings.ReplaceAll(label, ", ", " · "))
			el.OnClick(func() { s.m17BarOpen("agent", id, away, s.m17.face[id], s.m17.faceSeen[id]) })
			el.Draw(func(_ *ui.Painter, r ui.Rect) {
				// Faces are drawn in window coordinates: the card stands in the stage's.
				s.m17.face[id] = rect{float64(r.X), float64(r.Y) - HeaderH, float64(r.W), float64(r.H)}
				s.m17.faceSeen[id] = true
			})
			el.Children(func() {
				Avatar(c, FaceOf(f.a.ID, f.a.Harness, InkStatus(f.a.Phase), f.a.Orch, weightFor(22)), 22)
				if f.a.Phase == "waiting" {
					ui.Box(c).Absolute().Right(-1).Top(-1).Size(7, 7).Radius(3.5).Background(k.Wait).Shadow(0, 0, 0, 1.5, k.Paper)
				}
			})
		}
		for i, e := range remote {
			e := e
			key := m17RemoteFaceKey(e.MachineID, e.AgentID)
			label := m17RemoteAgentLabel(e)
			status := "done"
			if e.Why == "waiting" {
				status = "waiting"
			}
			el := ui.Box(c).Absolute().Left(float32(len(faces)+i)*14).Top(0).Size(24, 24).Radius(12).Background(k.Paper).
				Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Key("rface-" + key).
				Label(label).Tooltip(strings.ReplaceAll(label, ", ", " · "))
			el.OnClick(func() {
				s.m17BarOpenRemote("agent", key, e.MachineID, e.AgentID, s.m17.face[key], s.m17.faceSeen[key], e.At)
			})
			el.Draw(func(_ *ui.Painter, r ui.Rect) {
				s.m17.face[key] = rect{float64(r.X), float64(r.Y) - HeaderH, float64(r.W), float64(r.H)}
				s.m17.faceSeen[key] = true
			})
			el.Children(func() {
				Avatar(c, FaceOf(e.AgentID, e.Harness, status, e.Orch, weightFor(22)), 22)
				if e.Why == "waiting" {
					ui.Box(c).Absolute().Right(-1).Top(-1).Size(7, 7).Radius(3.5).Background(k.Wait).Shadow(0, 0, 0, 1.5, k.Paper)
				}
				m17RemoteMarks(c, k, e.WorkspaceIcon, e.WorkspaceName, e.MachineName)
			})
		}
	})
}

// m17ArtifactStack is the same group's artifacts: what agents changed and no
// one has looked at, newest first, five on a desk (bar-inbox.ts · groupSize).
// A face opens its card; the card's Open shows it.
func (s *Store) m17ArtifactStack(c *ui.Context, k Ink) {
	s.m17.ensure()
	s.m17ArtifactsStart()
	all := s.m17ArtifactInbox()
	if s.stop == StopArtifacts {
		return // its faces are the stop's own tiles
	}
	shown := all
	if len(shown) > m17GroupSize {
		shown = shown[:m17GroupSize]
	}
	// The other machines' news after this machine's (BarRemote.tsx · RemoteItemFace).
	remote := s.m17RemoteItems()
	if room := m17GroupSize - len(shown); len(remote) > room {
		remote = remote[:max(0, room)]
	}
	if len(shown) == 0 && len(remote) == 0 {
		return
	}
	w := float32(24 + (len(shown)+len(remote)-1)*14)
	ui.Box(c).Size(w, 24).Margin(2, 0, 0, 0).ZIndex(45).Children(func() {
		for i, art := range shown {
			a := art
			label := map[bool]string{true: "Browser", false: "Note"}[a.Kind == "browser"] + ": " + a.Title + ", " + a.WorkspaceName + ", new"
			el := ui.Box(c).Absolute().Left(float32(i)*14).Top(0).Size(24, 24).Radius(12).Background(k.Paper).Border(1, k.Hair2).
				AlignItems(ui.Center).Justify(ui.Center).Key("bar-item-face-" + a.ID).Label(label)
			el.OnClick(func() {
				s.m17Seen(a.ID, a.At)
				s.m17BarOpen("item", a.ID, false, s.m17.face[a.ID], s.m17.faceSeen[a.ID])
			})
			el.Draw(func(_ *ui.Painter, r ui.Rect) {
				s.m17.face[a.ID] = rect{float64(r.X), float64(r.Y) - HeaderH, float64(r.W), float64(r.H)}
				s.m17.faceSeen[a.ID] = true
			})
			el.Children(func() {
				if a.Kind == "browser" {
					ui.Box(c).Size(18, 18).Radius(4).Background(tintOf(a.ID))
				} else {
					ui.Box(c).Size(18, 18).Radius(4).Background(k.Note).Children(func() {
						ui.Text(c, "¶").Font(Mono).FontSize(10).FontWeight(700).TextColor(k.NoteText)
					})
				}
			})
		}
		for i, e := range remote {
			e := e
			key := m17RemoteFaceKey(e.MachineID, e.ID)
			label := m17RemoteItemLabel(e)
			el := ui.Box(c).Absolute().Left(float32(len(shown)+i)*14).Top(0).Size(24, 24).Radius(12).Background(k.Paper).
				Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Key("ritem-face-" + key).
				Label(label).Tooltip(strings.ReplaceAll(label, ", ", " · "))
			el.OnClick(func() { s.m17BarOpenRemote("item", key, e.MachineID, e.ID, s.m17.face[key], s.m17.faceSeen[key], e.At) })
			el.Draw(func(_ *ui.Painter, r ui.Rect) {
				s.m17.face[key] = rect{float64(r.X), float64(r.Y) - HeaderH, float64(r.W), float64(r.H)}
				s.m17.faceSeen[key] = true
			})
			el.Children(func() {
				if e.Kind == "browser" {
					ui.Box(c).Size(18, 18).Radius(4).Background(tintOf(e.ID))
				} else {
					ui.Box(c).Size(18, 18).Radius(4).Background(k.Note).Children(func() {
						ui.Text(c, "¶").Font(Mono).FontSize(10).FontWeight(700).TextColor(k.NoteText)
					})
				}
				m17RemoteMarks(c, k, e.WorkspaceIcon, e.WorkspaceName, e.MachineName)
			})
		}
	})
}
