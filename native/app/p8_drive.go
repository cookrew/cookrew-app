package app

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// DRIVING A TRIAL BUILD (P8). A shipped bundle run with -sandbox is checked from
// outside without taking the owner's keyboard or mouse: a line at a time, each the
// Store action a press or a key makes (connect_desktop.go reads the lines on
// SIGUSR2 and captures the window on SIGUSR1). A release run never calls it.
//
//	away                   first run's "Look around first"
//	workspace <name> <folder>  a workspace made as the sheet's Create makes it
//	shell <name>           a Shell card made (as the Setup line makes one), opened live
//	newshell               a shell made and opened, as SHELF's + and ⌘T make one
//	open <name>            an agent or a shell of the room, its full view opened
//	agent <name>           a Claude Code card made, its full view opened live
//	look <chat|log|live>   the full view's look
//	draft <words>          the box's words for the agent it carries, as typed
//	send                   the box's Enter
//	prompt <words>         draft and send at once
//	type <text>            words to the open terminal, as its keys send them
//	enter                  the Return key there
//	stop <name>            the bar's devices / workspaces / agents / artifacts pill
//	item <id>              an artifact's Shelf row pressed (its card)
//	full                   the standing card's full screen key; again leaves full screen
//	pane <hide|show>       the pinned card beside the conversation, as its key and the edge's
//	back                   the topmost thing open closes, as Cmd+W closes it
//	screen                 what the open terminal shows, its lines joined by ⏎

// Drive runs one line on the UI thread; it reports what it could not do.
func (s *Store) Drive(line string) string {
	verb, arg, _ := strings.Cut(strings.TrimSpace(line), " ")
	switch verb {
	case "away":
		if s.first == nil {
			return "no first run"
		}
		s.first.away = true
	case "workspace":
		// workspace <name> <folder>: made as the sheet's Create makes it (the same
		// backend call), without the sheet's 10 s folder check — a trial machine under
		// load misses that, and what is being checked here is the app and its daemon.
		// The folder is the last word, a path; the name is what is left.
		name, dir := arg, ""
		if i := strings.LastIndexByte(arg, ' '); i > 0 {
			if last := arg[i+1:]; strings.HasPrefix(last, "/") || strings.HasPrefix(last, "~") {
				name, dir = arg[:i], last
			}
		}
		backend, ok := s.src.(source.WorkspaceCreate)
		if !ok || strings.TrimSpace(dir) == "" {
			return "workspace <name> <folder>"
		}
		go func() {
			ctx, cancel := context.WithTimeout(s.ctx, 120*time.Second)
			defer cancel()
			_, err := backend.CreateWorkspace(ctx, strings.TrimSpace(name), strings.TrimSpace(dir), "")
			s.update(func() {
				if err != nil {
					s.Err = "drive: workspace: " + err.Error()
				}
			})
		}()
	case "newshell":
		s.NewShell()
	case "open":
		if ws := s.openWorkspace(); ws != nil {
			for _, a := range ws.Agents {
				if a.Name == strings.TrimSpace(arg) {
					s.openFull(a.ID)
					return ""
				}
			}
		}
		return "nobody called " + arg
	case "shell", "agent":
		makers, ok := s.src.(source.Makers)
		if !ok {
			return "this source makes no cards"
		}
		preset := "Shell"
		if verb == "agent" {
			preset = "Claude Code"
		}
		go s.p8DriveCard(makers, verb, preset, arg)
	case "look":
		// look <chat|log|live>: the full view's look, as its look button picks it.
		switch l := strings.TrimSpace(arg); l {
		case LookChat, LookLog, LookLive:
			s.look = l
		default:
			return "look chat | look log | look live"
		}
	case "draft", "send", "prompt":
		// draft <words>: the box's words for the agent it carries, as typed (the next frames put
		// them on its line); send: the box's Enter; prompt <words>: both at once.
		to, rows := s.promptTo()
		if to == "" {
			return "the box carries no agent"
		}
		if verb != "send" {
			*s.promptDraft(to) = arg
		}
		if verb != "draft" {
			s.promptSubmit(to, rows)
		}
		if s.pr.err != "" {
			return s.pr.err
		}
	case "stop":
		// stop <devices|workspaces|agents|artifacts>: the bar's pill of that name. With no
		// artifacts page, that pill opens the Shelf (owner 12-15).
		name := strings.TrimSpace(arg)
		if name == "artifacts" {
			s.showShelf()
			break
		}
		stop, ok := p8DriveStops[name]
		if !ok {
			return "stop devices | stop workspaces | stop agents | stop artifacts"
		}
		s.goStop(stop)
	case "item":
		// item <id>: an artifact opened as its card, as its Shelf row does.
		if strings.TrimSpace(arg) == "" {
			return "item <id>"
		}
		s.openItem(strings.TrimSpace(arg))
	case "full":
		// full: the standing card's artifact alone over the window (art_full.go); again leaves it.
		if s.browser.full {
			s.browser.full = false
			break
		}
		_, things, _ := s.itemDeck()
		t, ok := things[s.paneShownID()]
		if !ok {
			return "no artifact's card stands"
		}
		s.goFull(itemBrowserCard(t, s.itemCard(t.ID)))
	case "pane":
		// pane hide | pane show: the pinned card beside the conversation (artifact_pane.go).
		switch strings.TrimSpace(arg) {
		case "hide":
			s.foldPane(true)
		case "show":
			s.foldPane(false)
		default:
			return "pane hide | pane show"
		}
	case "back":
		if !s.CmdW() {
			return "nothing open"
		}
	case "feedback":
		card := s.itemCard(s.item)
		if card == nil || card.Artifact == nil || s.deskSrc() == nil {
			return "open an artifact with item <id> first"
		}
		s.openPhoneDesk(card.ID)
	case "screen":
		if s.term == nil || s.term.Scr == nil {
			return "no terminal open"
		}
		return strings.Join(strings.Fields(strings.ReplaceAll(s.term.Scr.Text(), "\n", " ⏎ ")), " ")
	case "type", "enter":
		if s.term == nil || s.term.input == nil {
			return "no terminal open"
		}
		if verb == "enter" {
			arg = "\r"
		}
		s.term.input(arg)
	case "allow":
		// allow screen | allow accessibility: the same call the desk's Allow row
		// makes (remote_rows.go · open), for a trial run that has to see the OS.
		rc, ok := s.src.(source.RemoteControl)
		if !ok {
			return "no remote control here"
		}
		pane := strings.TrimSpace(arg)
		if pane != "screen" && pane != "accessibility" {
			return "allow screen | allow accessibility"
		}
		done := make(chan string, 1)
		go func() {
			ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
			defer cancel()
			if err := rc.OpenScreenSettings(ctx, pane); err != nil {
				done <- p8DriveErr(err)
				return
			}
			done <- "asked for " + pane
		}()
		select {
		case msg := <-done:
			return msg
		case <-time.After(20 * time.Second):
			return "no answer in 20s"
		}
	case "secret":
		// secret seal <value> | secret unseal <sealed>: the app's own keychain
		// sealer (native/shell_secrets.go), for a trial run that has to prove a
		// value survives a restart. Nothing else drives it.
		op, rest, _ := strings.Cut(arg, " ")
		switch op {
		case "seal":
			if s.Sealer == nil {
				return "no sealer"
			}
			sealed, err := s.Sealer.Seal(rest)
			if err != nil {
				return p8DriveErr(err)
			}
			return sealed
		case "unseal":
			if s.Sealer == nil {
				return "no sealer"
			}
			plain, err := s.Sealer.Unseal(rest)
			if err != nil {
				return p8DriveErr(err)
			}
			return plain
		}
		return "secret seal <value> | secret unseal <sealed>"
	default:
		return "unknown: " + verb
	}
	return ""
}

// p8DriveCard makes a card from a preset and opens its full view live, once the card is on the crew.
func (s *Store) p8DriveCard(makers source.Makers, verb, preset, name string) {
	ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
	defer cancel()
	raw, err := makers.CreateTerminal(ctx, map[string]any{"name": name, "preset": preset, "position": map[string]float64{"x": 200, "y": 200}, "orch": false})
	var made struct {
		ID string `json:"id"`
	}
	if err == nil {
		err = json.Unmarshal(raw, &made)
	}
	if err != nil || made.ID == "" {
		s.update(func() { s.Err = "drive: " + verb + ": " + strings.TrimSpace(p8DriveErr(err)) })
		return
	}
	// Opened only once the card is on the crew: the full view closes itself on a
	// card it cannot find (stageFull), and the fleet's update can come after the
	// create's answer.
	for ctx.Err() == nil {
		opened := make(chan bool, 1)
		s.update(func() {
			on := false
			if ws := s.openWorkspace(); ws != nil {
				for _, a := range ws.Agents {
					on = on || a.ID == made.ID
				}
			}
			if on {
				s.openFull(made.ID)
				s.look = LookLive
			}
			opened <- on
		})
		select {
		case on := <-opened:
			if on {
				return
			}
		case <-ctx.Done():
		}
		select {
		case <-time.After(200 * time.Millisecond):
		case <-ctx.Done():
		}
	}
	s.update(func() { s.Err = "drive: " + verb + ": the card never reached the crew" })
}

// artifacts has no page any more (owner 12-15): the drive verb opens the Shelf instead.
var p8DriveStops = map[string]Stop{"devices": StopDevices, "workspaces": StopWorkspaces, "agents": StopAgents}

func p8DriveErr(err error) string {
	if err == nil {
		return "no id"
	}
	return err.Error()
}
