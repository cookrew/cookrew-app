package app

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A SHELL IS A TOOL OF THE ROOM, NOT AN AGENT (owner 12-25: 「Shell操作体验优化，以及入口重放」). It had
// no way in at all since the canvas went, and one already there stood on the Bench as an agent at
// rest, its box saying "Reply to …". Now:
//
//   - it is made where the room's other tools are: SHELF's +, the capsule's artifacts + NEW, or
//     ⌘T; it starts in the folder of the agent in full, else the workspace's, and opens at once;
//   - it is listed on the Shelf, over the artifacts, never on the Bench;
//   - on a desk its view is the terminal alone, with the keyboard in it from the start: no prompt
//     box, as under an artifact. On a phone too, over a row of keys (shell_keys.go);
//   - left with `exit`, it says so, and the next key starts a new one in the same view
//     (src/main/pty-viewers.ts).

func isShell(a FleetAgent) bool { return a.Harness == "shell" }

// shellsOf is the room's shells, by name.
func shellsOf(ws *FleetWorkspace) []FleetAgent {
	var out []FleetAgent
	if ws == nil {
		return nil
	}
	for _, a := range ws.Agents {
		if isShell(a) {
			out = append(out, a)
		}
	}
	return out
}

// shelfTitle is the Shelf's caption: "SHELF · 3 ARTIFACTS", and "· 2 SHELLS" when it holds some.
func shelfTitle(artifacts, shells int) string {
	out := fmt.Sprintf("SHELF · %d ARTIFACTS", artifacts)
	if shells > 0 {
		out += " · " + strings.ToUpper(countOf(shells, "shell"))
	}
	return out
}

// shellMark is a shell's coin: a prompt in the round the other artifacts' coins have (stop_crew.go ·
// coin), its ring and the size of its sign theirs too, d across.
func shellMark(c *ui.Context, k Ink, d float32) ui.Element {
	return ui.Box(c).Size(d, d).Shrink(0).Radius(k.FaceR(d/2)).Background(k.Ink).Border(1.5, k.Paper).AlignItems(ui.Center).Justify(ui.Center).IgnoreInput(true).Children(func() {
		ui.Text(c, "›_").Font(Mono).FontSize(d * 0.42).FontWeight(700).LineHeight(1).TextColor(k.Card).NoWrap()
	})
}

// chatSideShell is a shell's row on the Shelf: its mark, its name and the folder it works in.
func (s *Store) chatSideShell(c *ui.Context, k Ink, a FleetAgent, w float32) {
	id := a.ID
	row := ui.Row(c.Key("chat-shell-" + id)).Width(w).MinHeight(40).AlignItems(ui.Center).Gap(7).Label("Open shell: " + a.Name)
	if s.full == id {
		shelfRing(row, k)
	}
	tapFeel(row.OnClick(func() { s.openFull(id) }), k.Ink, 0)
	s.agentHold(row, id, a.Name)
	row.Children(func() {
		shellMark(c, k, 18)
		ui.Text(c, a.Name).Font(k.face()).FontSize(12.5).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
		if dir := s.shellFolder(id); dir != "" {
			ui.Text(c, dir).Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine().MaxWidth(w * 0.45).Shrink(0)
		}
	})
}

var homeDir = regexp.MustCompile(`^/(?:Users|home)/[^/]+(/|$)`)

// shellFolder is where a shell was started, home as ~: "~/work/site"; "" when it is no shell or not known.
func (s *Store) shellFolder(id string) string {
	card := s.itemCard(id)
	if card == nil || card.Kind != "terminal" || strings.TrimSpace(card.Command) != "" {
		return ""
	}
	return homeDir.ReplaceAllString(card.Cwd, "~$1")
}

// shellAlone is whether a shell stands in full on a desk: its terminal is all there is to type into,
// so no prompt box is drawn (a phone's box is its keyboard's way in, and stays).
func (s *Store) shellAlone() bool {
	if s.full == "" || s.itemAlone() || !s.linkedFull() || s.stageW <= p6NarrowW {
		return false
	}
	return s.recordless(&FleetAgent{ID: s.full})
}

// canMakeShell: this machine's owner, in a workspace. A room's member makes agents only.
func (s *Store) canMakeShell() bool {
	_, ok := s.src.(source.Makers)
	return ok && s.member == nil && s.Workspace != nil && s.openWorkspace() != nil
}

// NewShell makes a shell in the open workspace and opens it (⌘T, SHELF's +).
func (s *Store) NewShell() {
	st := &s.deep.arts
	if s.p6.guest != nil || st.making != "" || !s.canMakeShell() {
		return
	}
	makers := s.src.(source.Makers)
	nodes, names := s.nodesOf("terminal")
	x, y := nextSpot(nodes)
	opts := map[string]any{"name": freeName("Shell", names), "preset": "Shell",
		"position": map[string]float64{"x": x, "y": y}, "orch": false}
	if card := s.itemCard(s.full); card != nil && card.Cwd != "" {
		opts["cwd"] = card.Cwd // beside the agent in full: in its folder
	}
	st.making = "shell"
	ctx := s.ctx
	go func() {
		raw, err := makers.CreateTerminal(ctx, opts)
		var made struct{ ID string }
		if err == nil {
			err = json.Unmarshal(raw, &made)
		}
		if err == nil && made.ID == "" {
			err = fmt.Errorf("the machine named no card")
		}
		s.update(func() {
			st.making = ""
			if err != nil {
				s.Err = "That shell could not be made: " + err.Error()
				return
			}
			s.Err = ""
			// Opened once the crew has it (media_open.go · openMadeCard).
			st.openingAgent, st.opening, st.openingAt = made.ID, "", time.Now()
		})
	}()
}

// ── the shell in full ──

// shellEndedH is the height of the line over a shell that ended.
const shellEndedH = 44

// shellEnded is whether the shell in this view was running here and is no more. One not started yet
// reads offline too, for the moment its pane takes to come: that is no end.
func (t *liveTerm) shellEnded(phase string) bool {
	if phase != "offline" {
		t.ran = true
		return false
	}
	return t.ran
}

// takesKeys is whether a shell's view takes the keyboard now: once as it opens, and again as ⤢ moves
// it between the Active column and the whole stage, where it is built anew and had lost it.
func (t *liveTerm) takesKeys(whole bool) bool {
	at := map[bool]string{true: "stage", false: "column"}[whole]
	if t.keysAt == at {
		return false
	}
	t.keysAt = at
	return true
}

// shellEndedLine says that the shell ended, and what starts another.
func (s *Store) shellEndedLine(c *ui.Context, k Ink, a *FleetAgent, w float32) ui.Element {
	id := a.ID
	return ui.Row(c.Key("shell-ended")).Size(w, shellEndedH).Padding(0, 6, 0, 12).Gap(8).AlignItems(ui.Center).Background(k.Paper2).
		Label("This shell ended").Children(func() {
		ui.Text(c, "This shell ended. Press ⏎ for a new one here.").Font(k.face()).FontSize(12).TextColor(k.InkSoft).SingleLine().Grow(1).Shrink(1).MinWidth(0)
		tapFeel(ui.Box(c).Height(24).Padding(0, 10).Radius(k.R(12)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
			Key("shell-remove").Label("Remove "+a.Name).OnClick(func() { s.closing, s.closeErr = id, "" }).Children(func() {
			ui.Text(c, "Remove").Font(k.face()).FontSize(11.5).TextColor(k.Ink).NoWrap()
		}), k.Ink, k.R(12))
	})
}
