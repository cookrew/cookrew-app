package app

import "github.com/egoist/mygo/ui"

// The zoom's controls at the foot of the stage (zoom.css · .zv-controls): the
// way back, the stops (devices, workspaces), the two groups of the open
// workspace (artifacts, agents with the faces that want you), and the new
// agent's slot. A pill 46 high, 14 above the stage's foot, centred.

const (
	dockH      = 46
	dockBottom = 14
)

func (s *Store) dock(c *ui.Context, k Ink, stageW, stageH float32) {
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
func (s *Store) attentionStack(c *ui.Context, k Ink) {
	type face struct {
		a    FleetAgent
		away bool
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
					faces = append(faces, face{a, !here})
				}
			}
		}
	}
	if len(faces) > 4 {
		faces = faces[:4]
	}
	w := float32(24)
	if n := len(faces); n > 0 {
		w = 24 + float32(n-1)*14
	}
	ui.Box(c).Size(w, 24).Children(func() {
		for i, f := range faces {
			ui.Box(c).Absolute().Left(float32(i)*14).Top(0).Size(24, 24).Radius(12).Background(k.Paper).Border(1, k.Hair2).
				AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				Avatar(c, FaceOf(f.a.ID, f.a.Harness, InkStatus(f.a.Phase), f.a.Orch, weightFor(22)), 22)
				if f.a.Phase == "waiting" {
					ui.Box(c).Absolute().Right(-1).Top(-1).Size(7, 7).Radius(3.5).Background(k.Wait).Shadow(0, 0, 0, 1.5, k.Paper)
				}
			}).Key("face-" + f.a.ID)
		}
	})
}
