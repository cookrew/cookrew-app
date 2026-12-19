package app

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

// THE PROMPT'S BOX ON THE CONSOLE'S DEVICES LEVEL (console/ConsolePrompt.tsx; owner
// 2026-12-05: the console's Devices works as the desktop's, whose devices stop has
// the bar and, under it, the box: "New agent in Cookrew Dev…"). The console has no
// machine in scope, so the box names where: the workspace of the agent last stood
// on, else the first one drawn, and a chip to choose another. The harness chip
// offers that machine's own presets, the one last used first (harness-pref.ts).
// Enter makes the agent there with the words as its first task (new-agent-call.ts,
// through the page's relay line); the level stays, and its face lands on that
// machine's screen at the next read.

// new-agent-call.ts's bounds.
const (
	consolePresetsRoute = "api/presets"
	consoleNameMax      = 120
	consolePresetMax    = 80
	// consolePromptMax is PROMPT_MAX: as long as a first task the desktop's box takes in one go.
	consolePromptMax = 16_000
	// consoleBodyMax is relay-machine-call.ts · BODY_MAX.
	consoleBodyMax = 64 * 1024
	// consolePresetsKept is ConsolePrompt.tsx · PRESETS_KEPT_MS.
	consolePresetsKept = time.Minute
	// harnessKey and harnessFallback are harness-pref.ts's KEY and FALLBACK; shellPreset its SHELL_PRESET.
	harnessKey      = "cookrew.new-agent-harness"
	harnessFallback = "Claude Code"
	shellPreset     = "Shell"
)

var consoleWorkspaceID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// promptSpot is ConsolePrompt.tsx · PromptSpot: a workspace the box can make an agent in.
type promptSpot struct {
	key, machine, machineName, workspace, workspaceName string
}

// consolePromptSpots is promptSpots over the machines the canvas lights (inboxMachines).
func consolePromptSpots(machines []Machine) []promptSpot {
	var out []promptSpot
	for _, m := range machines {
		if m.Said != "" || m.Snapshot == nil {
			continue
		}
		for _, ws := range m.Snapshot.Workspaces {
			out = append(out, promptSpot{key: m.ID + "|" + ws.ID, machine: m.ID, machineName: m.nameOf(), workspace: ws.ID, workspaceName: ws.Name})
		}
	}
	return out
}

// consoleSpotOf is spotOf: the chosen one while it is drawn, else the last agent's workspace, else the first.
func consoleSpotOf(spots []promptSpot, chosen, near string) *promptSpot {
	for _, key := range []string{chosen, near} {
		if key == "" {
			continue
		}
		for i := range spots {
			if spots[i].key == key {
				return &spots[i]
			}
		}
	}
	if len(spots) > 0 {
		return &spots[0]
	}
	return nil
}

// consoleNameTwice is nameTwice: the same workspace name on more than one machine.
func consoleNameTwice(spots []promptSpot, spot promptSpot) bool {
	for _, one := range spots {
		if one.machine != spot.machine && one.workspaceName == spot.workspaceName {
			return true
		}
	}
	return false
}

// consoleMadeLine is madeLine: what a make said, in one line, and whether it is a refusal.
// Nothing came back is never "try again": a second send could start a second agent.
func consoleMadeLine(answer console.MachineAnswer, spot promptSpot) (string, bool) {
	if answer.Status == 200 {
		return "New agent started in " + spot.workspaceName + " on " + spot.machineName + ".", false
	}
	if answer.Status == 0 {
		return "No answer from " + spot.machineName + ": the agent may not have started. Look on its screen before sending again.", true
	}
	var said struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(answer.Body, &said) == nil {
		if s, ok := said.Error.(string); ok {
			if r := []rune(s); len(r) > 200 {
				s = string(r[:200])
			}
			return spot.machineName + " did not start it: " + s, true
		}
	}
	return spot.machineName + " did not start it. Try again.", true
}

// consoleNewAgentCall is new-agent-call.ts · newAgentCall: the one route and body that make it, ok false for anything that is not one.
func consoleNewAgentCall(workspaceID, name, preset, prompt string) (route string, body []byte, ok bool) {
	if !consoleWorkspaceID.MatchString(workspaceID) {
		return "", nil, false
	}
	name = jsTrim(name)
	if r := []rune(name); len(r) > consoleNameMax {
		name = string(r[:consoleNameMax])
	}
	preset, prompt = jsTrim(preset), jsTrim(prompt)
	if name == "" || preset == "" || len([]rune(preset)) > consolePresetMax || prompt == "" || len([]rune(prompt)) > consolePromptMax {
		return "", nil, false
	}
	// Placed at the origin: the zoom reads no positions, and the machine's own box does the same for a first card.
	body, _ = json.Marshal(map[string]any{"name": name, "preset": preset, "prompt": prompt, "autoName": true, "orch": false, "position": map[string]int{"x": 0, "y": 0}})
	return "api/terminals?seat=" + workspaceID, body, true
}

// consolePresetNames is presetNamesOf: the preset names a machine offers, each once; none for anything else.
func consolePresetNames(raw []byte) []string {
	var list []map[string]any
	if json.Unmarshal(raw, &list) != nil {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, one := range list {
		name, _ := one["name"].(string)
		if name == "" || len([]rune(name)) > consolePresetMax || seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
	}
	return out
}

// lastHarness is harness-pref.ts · lastHarness: the last one used, else Claude Code, else the first offered.
func lastHarness(kept console.KV, offered []string) string {
	if kept != nil {
		if saved, ok := kept.Get(harnessKey); ok && saved != "" && containsString(offered, saved) {
			return saved
		}
	}
	if containsString(offered, harnessFallback) {
		return harnessFallback
	}
	if len(offered) > 0 {
		return offered[0]
	}
	return harnessFallback
}

// rememberHarness is harness-pref.ts · rememberHarness (a shell never is).
func rememberHarness(kept console.KV, name string) {
	if kept == nil || name == shellPreset {
		return
	}
	_ = kept.Set(harnessKey, name)
}

func containsString(list []string, s string) bool {
	for _, one := range list {
		if one == s {
			return true
		}
	}
	return false
}

// consolePrompt is ConsolePrompt's state, and DevicesCanvas's promptOpen.
type consolePrompt struct {
	set, open bool
	chosen    string
	near      string // the workspace of the agent last stood on, held while the box has words
	words     string
	menu      string // harness | where | ""
	// offered is the presets of offeredFor (that machine's, never the last one's); harness the one picked there.
	offered            []string
	offeredFor         string
	harness, harnessOn string
	asking             bool
	askAgain           time.Time
	busy               bool
	said               string
	bad                bool
	saidAt             time.Time
	blur, focus        bool
	// held is each machine's preset list, asked once a minute at most (presetsOf).
	held map[string]presetsHeld
}

type presetsHeld struct {
	at    time.Time
	names []string
}

// promptRoom is DevicesCanvas.tsx · BAR_AND_PROMPT_ROOM, else BAR_ROOM: what the row leaves at the foot.
func (a *ConsoleApp) promptRoom() float64 {
	if a.prompt.open {
		return dcBarAndPromptRoom
	}
	return dcBarRoom
}

// dcBarAndPromptRoom is DevicesCanvas.tsx · BAR_AND_PROMPT_ROOM.
const dcBarAndPromptRoom = 150

// promptSetUp: the box stands open on a desktop's width, folded into its face on a phone's (DevicesCanvas · promptOpen).
func (a *ConsoleApp) promptSetUp(w float64) {
	if !a.prompt.set {
		a.prompt.set, a.prompt.open = true, w >= 760
	}
}

// promptShown: open, and no machine being gone into.
func (a *ConsoleApp) promptShown(opening string) bool { return a.prompt.open && opening == "" }

// promptSeed is the prompt's face at the bar's end (prompt/face-slot.ts): a new agent's dashed
// ring, the seal's ＋ on it; a press opens or folds the box.
func (a *ConsoleApp) promptSeed(c *ui.Context, k Ink, opening string) {
	shown := a.promptShown(opening)
	label := "New agent"
	if shown {
		label = "Fold the prompt"
	}
	b := ui.Box(c).Size(30, 30).Radius(k.R(15)).Background(k.Paper).Border(1.5, k.InkSoft).AlignItems(ui.Center).Justify(ui.Center).
		Key("dc-seed").Label(label).Tooltip(label).Children(func() {
		ui.Text(c, "＋").Font(Mono).FontSize(13).FontWeight(600).TextColor(k.SealText)
	})
	if shown {
		b.Border(1.5, k.Ink)
	} else {
		b.BorderStyle(ui.BorderDashed)
	}
	// Esc in a box with words leaves them there and gives the keyboard to the face (the desktop's faceFocus).
	if a.prompt.blur {
		a.prompt.blur = false
		b.Focusable().Focus()
	}
	tapButton(b, k.Ink, k.R(15), opening != "", func() { a.prompt.open, a.prompt.menu = !a.prompt.open, "" })
}

// presetsFor asks that machine for its presets (once a minute at most; an empty answer is asked again in 5 s).
func (a *ConsoleApp) presetsFor(machine string) {
	p := &a.prompt
	if p.offeredFor != machine {
		p.offeredFor, p.offered, p.asking = machine, nil, false
		p.askAgain = time.Time{}
	}
	if p.asking || len(p.offered) > 0 || (!p.askAgain.IsZero() && time.Now().Before(p.askAgain)) {
		return
	}
	if held, ok := p.held[machine]; ok && time.Since(held.at) < consolePresetsKept && len(held.names) > 0 {
		a.takePresets(machine, held.names)
		return
	}
	if a.ctx == nil {
		return
	}
	p.asking = true
	ctx := a.ctx
	go func() {
		load, stop := context.WithTimeout(ctx, 20*time.Second)
		answer := a.C.Calls.Send(load, machine, "GET", consolePresetsRoute, nil)
		stop()
		var names []string
		if answer.Status == 200 {
			names = consolePresetNames(answer.Body)
		}
		a.update(func() {
			p.asking = false
			if p.held == nil {
				p.held = map[string]presetsHeld{}
			}
			if len(names) > 0 {
				p.held[machine] = presetsHeld{time.Now(), names}
			}
			if p.offeredFor != machine {
				return
			}
			a.takePresets(machine, names)
			if len(p.offered) == 0 {
				p.askAgain = time.Now().Add(5 * time.Second)
				time.AfterFunc(5*time.Second, func() { a.update(func() {}) })
			}
		})
	}()
}

// takePresets: the harnesses (never the bare shell), the pick kept while it is offered, else the last used.
func (a *ConsoleApp) takePresets(machine string, names []string) {
	p := &a.prompt
	var harnesses []string
	for _, n := range names {
		if n != shellPreset {
			harnesses = append(harnesses, n)
		}
	}
	p.offered = harnesses
	if len(harnesses) == 0 {
		p.harness, p.harnessOn = "", ""
		return
	}
	if p.harnessOn != machine || !containsString(harnesses, p.harness) {
		p.harness, p.harnessOn = lastHarness(a.C.Kept, harnesses), machine
	}
}

// sendPrompt is ConsolePrompt.tsx · send: the agent made there, the words its first task.
func (a *ConsoleApp) sendPrompt(spot promptSpot) {
	p := &a.prompt
	preset, prompt := p.harness, jsTrim(p.words)
	if p.busy || p.harnessOn != spot.machine || preset == "" || prompt == "" {
		return
	}
	p.busy, p.said = true, ""
	ctx := a.ctx
	go func() {
		answer := console.MachineAnswer{}
		if route, body, ok := consoleNewAgentCall(spot.workspace, NameFromPrompt(prompt), preset, prompt); ok && len(body) <= consoleBodyMax && ctx != nil {
			load, stop := context.WithTimeout(ctx, 60*time.Second)
			answer = a.C.Calls.Send(load, spot.machine, "POST", route, body)
			stop()
		}
		line, bad := consoleMadeLine(answer, spot)
		a.update(func() {
			if !bad {
				p.words = ""
				rememberHarness(a.C.Kept, preset)
			}
			p.said, p.bad, p.saidAt, p.busy = line, bad, time.Now(), false
			// What it said fades after a while; a refusal stays until the next send.
			if !bad {
				time.AfterFunc(6*time.Second, func() { a.update(func() {}) })
			}
		})
	}()
}

// promptBox is ConsolePrompt.tsx: the said line, the dashed face, the harness chip, where, the words, Send.
func (a *ConsoleApp) promptBox(c *ui.Context, k Ink, w float64, machines []Machine) {
	p := &a.prompt
	narrow := w < 760
	phone := w <= p6NarrowW
	spots := consolePromptSpots(machines)
	// A card stood on moves the box to its workspace, never while the box has words.
	if r := a.devices.m17.remote; r != nil && r.WorkspaceID != "" && jsTrim(p.words) == "" {
		p.near = r.MachineID + "|" + r.WorkspaceID
	}
	spot := consoleSpotOf(spots, p.chosen, p.near)
	if spot != nil {
		a.presetsFor(spot.machine)
	}
	harness := ""
	if spot != nil && p.harnessOn == spot.machine {
		harness = p.harness
	}
	if p.said != "" && !p.bad && time.Since(p.saidAt) >= 6*time.Second {
		p.said = ""
	}
	where := ""
	if spot != nil {
		where = spot.workspaceName
		if narrow || consoleNameTwice(spots, *spot) {
			where = spot.workspaceName + " on " + spot.machineName
		}
	}
	placeholder := "No machine to start an agent on yet"
	if spot != nil {
		placeholder = promptPlaceholder(nil, "devices", where, "", false, false)
	}
	ready := spot != nil && harness != "" && jsTrim(p.words) != "" && !p.busy
	send := func() {
		if ready {
			a.sendPrompt(*spot)
		}
	}
	bw := float32(min(1040, w-24))
	bottom := float32(14)
	if phone {
		bw, bottom = float32(w-16), 8
	}
	// The menus close on a press anywhere else, and on Esc.
	if p.menu != "" {
		if c.Shortcut(0, ui.KeyEscape) {
			p.menu = ""
		}
		ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).ZIndex(43).OnClick(func() { p.menu = "" })
	}
	ui.Row(c).Absolute().Left(0).Right(0).Bottom(bottom).Justify(ui.Center).ZIndex(44).PassThrough().Children(func() {
		ui.Column(c).Width(bw).Key("dc-prompt").Children(func() {
			if p.said != "" {
				col := k.Ink
				if p.bad {
					col = k.Wait
				}
				// .dcp-said: over the bar above the box, centred.
				ui.Row(c).Absolute().Left(0).Right(0).Bottom(44 + 62).Justify(ui.Center).PassThrough().Children(func() {
					ui.Text(c, p.said).Font(k.face()).FontSize(13).LineHeight(1.4).TextColor(col).TextAlign(ui.Center).Wrap().MaxWidth(min(520, bw)).
						Padding(6, 12).Radius(k.R(8)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Key("dcp-said").Label(p.said)
				})
			}
			gap, left := float32(8), float32(8)
			if phone {
				gap, left = 6, 6
			}
			edge := k.Hair2
			box := ui.Row(c).Width(bw).MinHeight(44).Padding(4, 6, 4, left).Gap(gap).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Card).
				Shadow(0, 8, 24, 0, k.shadow(k.Shadow)).Role(ui.RoleGroup).Label("New agent").OnClick(func() {})
			box.InsetShadow(0, 0, 0, 1, edge).Children(func() {
				if !phone {
					ui.Box(c).Size(26, 26).Shrink(0).Radius(k.R(13)).Border(1.5, k.InkSoft).BorderStyle(ui.BorderDashed)
				}
				chipMax := float32(260)
				if phone {
					chipMax = 92
				}
				chip := func(key, label, title string, disabled bool, open string, body func()) {
					b := ui.Row(c).MinHeight(30).MaxWidth(chipMax).Padding(0, 10).Gap(4).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Paper).
						InsetShadow(0, 0, 0, 1, k.Hair2).Shrink(0).Key(key).Label(label).Tooltip(title).Children(body)
					tapButton(b, k.Ink, k.R(999), disabled, func() {
						if p.menu == open {
							p.menu = ""
						} else {
							p.menu = open
						}
					})
				}
				menu := func(label string, items []string, smalls []string, on int, pick func(int)) {
					ui.Column(c).Absolute().Left(0).Bottom(30+8).MinWidth(200).MaxHeight(400).Padding(4).Radius(k.R(10)).Background(k.Card).
						InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 30, 0, k.shadow(k.Shadow)).ZIndex(46).Role(ui.RoleMenu).Label(label).Children(func() {
						for i, it := range items {
							bg := ui.Transparent
							if i == on {
								bg = k.Paper2
							}
							tapFeel(ui.Row(c).FillWidth().Padding(8, 10).Radius(k.R(6)).Background(bg).Role(ui.RoleMenuItemRadio).Checked(i == on).
								Label(it).Key("dcp-"+label+"-"+it).OnClick(func() { pick(i); p.menu, p.focus = "", true }), k.Ink, k.R(6)).Children(func() {
								ui.Text(c, it).Font(Mono).FontSize(13).TextColor(k.Ink).NoWrap()
								if smalls != nil {
									ui.Text(c, " · "+smalls[i]).Font(Mono).FontSize(11).TextColor(k.InkSoft).NoWrap()
								}
							})
						}
					})
				}
				ui.Box(c).Shrink(0).Children(func() {
					shown := harness
					if shown == "" {
						shown = "…"
					}
					chip("dcp-harness", "Harness: "+shown, "", len(p.offered) == 0, "harness", func() {
						ui.Text(c, "＋ "+shown+" ▾").Font(Mono).FontSize(13).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
					})
					if p.menu == "harness" {
						on := -1
						for i, n := range p.offered {
							if n == harness {
								on = i
							}
						}
						menu("Harness", p.offered, nil, on, func(i int) {
							if spot != nil {
								p.harness, p.harnessOn = p.offered[i], spot.machine
							}
						})
					}
				})
				if len(spots) > 1 && spot != nil {
					ui.Box(c).Shrink(0).Children(func() {
						chip("dcp-where", "Where: "+spot.workspaceName+" · "+spot.machineName, spot.workspaceName+" · "+spot.machineName, false, "where", func() {
							wsMax := float32(140)
							if phone {
								wsMax = 64
							}
							ui.Text(c, spot.workspaceName).Font(Mono).FontSize(13).TextColor(k.Ink).SingleLine().MaxWidth(wsMax).Shrink(0)
							if !narrow {
								ui.Text(c, " · "+spot.machineName).Font(Mono).FontSize(13).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
							}
							ui.Text(c, " ▾").Font(Mono).FontSize(13).TextColor(k.Ink).NoWrap().Shrink(0)
						})
						if p.menu == "where" {
							var ws, ms []string
							on := -1
							for i, one := range spots {
								ws, ms = append(ws, one.workspaceName), append(ms, one.machineName)
								if one.key == spot.key {
									on = i
								}
							}
							menu("Where", ws, ms, on, func(i int) { p.chosen = spots[i].key })
						}
					})
				}
				in := imeTextInputBase(c.Key("dcp-words"), &p.words).Placeholder(placeholder).Label(placeholder).PlaceholderColor(k.Muted).
					CaretColor(k.Ink).Font(Mono).FontSize(13).TextColor(k.Ink).Height(34).Padding(0, 6).Grow(1).Shrink(1).MinWidth(0)
				if spot == nil {
					in.Disabled(true)
				}
				if r := []rune(p.words); len(r) > consolePromptMax {
					p.words = string(r[:consolePromptMax])
				}
				if p.focus {
					p.focus = false
					in.Focus()
				}
				in.OnTextKey(func(tk ui.TextKey) bool {
					switch tk.Key {
					case ui.KeyEnter:
						send()
						return true
					case ui.KeyEscape:
						if p.menu != "" {
							p.menu = ""
						} else if jsTrim(p.words) != "" {
							p.blur = true
						} else {
							p.open = false
						}
						return true
					}
					return false
				})
				sendBg := k.Seal
				b := ui.Box(c).Size(36, 32).Shrink(0).Radius(k.R(10)).Background(sendBg).AlignItems(ui.Center).Justify(ui.Center).
					Key("dcp-send").Label("Send").Tooltip("Send").Children(func() {
					ui.Text(c, "→").Font(Mono).FontSize(15).FontWeight(600).TextColor(k.OnGold)
				})
				if !ready {
					b.Opacity(0.4)
				}
				tapButton(b, k.Ink, k.R(10), !ready, send)
			})
		})
	})
}
