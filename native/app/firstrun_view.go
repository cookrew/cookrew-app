package app

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ── the Setup card's line (routing/use-setup-terminal.ts) ────────────────

const (
	setupNowEvery = 800 * time.Millisecond // NOW_EVERY_MS
	setupNowMiss  = 15                     // NOW_MISSES
)

// setupCardOf is the workspace's Setup card (a Shell named Setup), "" when it has none.
func setupCardOf(raw json.RawMessage) string {
	var w Workspace
	if json.Unmarshal(raw, &w) != nil {
		return ""
	}
	for _, n := range w.Nodes {
		if n.Kind == "terminal" && n.Preset == "Shell" && n.Name == "Setup" {
			return n.ID
		}
	}
	return ""
}

// runSetupLine types a fix's line into the Setup card (made when there is
// none, right of the canvas on the 110 grid) and watches it to its end.
func (s *Store) runSetupLine(line string) {
	fr, ok1 := s.src.(source.SetupLines)
	makers, ok2 := s.src.(source.Makers)
	if !ok1 || !ok2 || (s.setupRun != nil && s.setupRun.running) {
		return
	}
	run := &setupRun{line: line, running: true}
	s.setupRun = run
	var cards []Card
	if s.Workspace != nil {
		cards = s.Workspace.Nodes
	}
	x, y := 0.0, 0.0
	if len(cards) > 0 {
		gx, gy := nextSpot(cards)
		x, y = gx/40*40, gy
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		end := func(why string) {
			s.update(func() { run.running, run.err = false, why })
		}
		raw, err := s.src.Workspace(ctx)
		card, fresh := setupCardOf(raw), false
		if err == nil && card == "" {
			var made struct {
				ID string `json:"id"`
			}
			out, err2 := makers.CreateTerminal(ctx, map[string]any{"name": "Setup", "preset": "Shell", "position": map[string]float64{"x": x, "y": y}, "orch": false})
			if err2 != nil {
				cancel()
				end(err2.Error())
				return
			}
			json.Unmarshal(out, &made)
			card, fresh = made.ID, true
		}
		answer, err := fr.SetupLineStart(ctx, card, line, true, fresh)
		cancel()
		switch {
		case err != nil:
			end("That line could not be sent. Try again.")
			return
		case !answer.OK:
			end(answer.Reason)
			return
		case answer.RunID == nil:
			s.update(func() {
				run.card, run.running = card, false
				if answer.Unwatched {
					run.err = "It is running in the pane below. When it ends, press Check again."
				}
			})
			return
		}
		s.update(func() { run.card, run.runID = card, *answer.RunID })
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(setupNowEvery):
			}
			c, stop := context.WithTimeout(s.ctx, 10*time.Second)
			now, err := fr.SetupLineNow(c, card, *answer.RunID)
			stop()
			// The answer is read on the UI thread; it says back whether the line is over.
			over := make(chan bool, 1)
			s.update(func() {
				done := false
				defer func() { over <- done }()
				if now == nil || err != nil {
					run.misses++
					if run.misses >= setupNowMiss {
						run.running, run.err, done = false, "Cookrew lost touch with that line, and it may still be running. Look at the pane below.", true
					}
					return
				}
				run.misses = 0
				switch now.State {
				case "running":
					run.lastLine = now.LastLine
					run.asking = ""
					if now.Asking != nil {
						run.asking = *now.Asking
					}
				case "ended", "none":
					run.running, done = false, true
					run.err = lineEndWords(now)
					s.checkComputer()
				}
			})
			select {
			case done := <-over:
				if done {
					return
				}
			case <-s.ctx.Done():
				return
			}
		}
	}()
}

// lineEndWords is setup-line.ts · lineEndWords.
func lineEndWords(now *source.SetupNow) string {
	if now.State == "none" {
		return ""
	}
	switch {
	case now.Code == nil:
		return "That line ended without saying how it went. What it printed is in the pane below."
	case *now.Code == 0:
		return ""
	case *now.Code == 130:
		return "Stopped before it finished."
	}
	return fmt.Sprintf("That did not work: it stopped with an error (exit %d). What it printed is in the pane below.", *now.Code)
}

// ── the screens ──────────────────────────────────────────────────────────

func frButton(c *ui.Context, k Ink, label string, primary, disabled bool, do func()) ui.Element {
	bg, fg := ui.Transparent, k.Muted
	if primary {
		bg, fg = k.Ink, k.Paper
	}
	b := ui.Box(c).Height(36).Padding(0, 18).Radius(k.R(999)).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Label(label).Children(func() {
		w := 400
		if primary {
			w = 600
		}
		ui.Text(c, label).Font(Sans).FontSize(13).FontWeight(w).TextColor(fg).NoWrap()
	})
	if !primary {
		b.Padding(0, 10)
	}
	return tapButton(b, fg, k.R(18), disabled, do)
}

// firstRunView draws the first run's page over the stage, w×h.
func (s *Store) firstRunView(c *ui.Context, k Ink, w, h float32) {
	f := s.first
	col := min(float32(620), w-48)
	// .fr-stage: padding 7vh 24px 96px — vh is the window's, not the stage's.
	ui.Scroll(c).Absolute().Left(0).Top(0).Size(w, h).Background(k.Paper).ZIndex(50).Children(func() {
		ui.Column(c).Width(w).Padding((h+HeaderH)*0.07, 24, 96, 24).AlignItems(ui.Center).Children(func() {
			ui.Column(c).Width(col).Children(func() {
				switch {
				case f.task != nil && f.task.State == "holding":
					s.firstWait(c, k, col)
				case f.stage == "preflight" || f.recheck:
					s.preflight(c, k, col)
				default:
					s.firstScreen(c, k, col)
				}
			})
		})
	})
}

func (s *Store) preflight(c *ui.Context, k Ink, w float32) {
	f := s.first
	// .fr-title: 500 30px/1.2 serif; the lede 13px/1.45 mono, 8 under it and 22 above the list.
	// .fr-title is a 36px line box (30 over 1.2): the face's own line is taller,
	// so the box is pinned to it and the glyphs hang where they may.
	// As many 36px lines as the title takes in the worn face (Glass's 30px mono is wider).
	titleLines := max(1, textLines(c, k.face(), "Let’s check this computer", 30, 500, w))
	ui.Box(c).Width(w).Height(36 * titleLines).Children(func() {
		ui.Text(c, "Let’s check this computer").Font(k.face()).FontSize(30).FontWeight(500).LineHeight(1.2).LetterSpacing(-0.3).TextColor(k.Ink).Wrap().Width(w)
	})
	ui.Text(c, "Cookrew runs AI agents that do real work in your folders. Here is what it found.").Font(Mono).FontSize(13).LineHeight(1.45).
		TextColor(k.Muted).Wrap().Width(w).Margin(8, 0, 22, 0)
	if f.rows == nil {
		ui.Text(c, "Checking…").Font(Mono).FontSize(13).LineHeight(1.45).TextColor(k.Muted)
	} else {
		held := s.setupRun != nil && s.setupRun.running
		ui.Box(c).Width(w).Height(1).Background(k.Hair2)
		for _, r := range f.rows {
			s.frRow(c, k, w, frRowData{state: r.State, name: r.Name, does: r.Does, note: r.Note, optional: r.Optional,
				word: map[string]string{"found": "Found", "missing": "Not found", "unknown": "Could not check"}[r.State],
				fix:  r.Fix, held: held})
		}
	}
	if run := s.setupRun; run != nil {
		if run.running {
			say := "Running below. The other buttons come back when it ends."
			if run.asking == "password" {
				say = "It is asking for this computer’s password. Type it in the pane below and press Enter. Nothing shows as you type. If you do not have it, press Stop."
			}
			ui.Row(c).Width(w).Gap(12).Margin(12, 0, 0, 0).AlignItems(ui.Center).Children(func() {
				ui.Text(c, say).Font(Mono).FontSize(13).LineHeight(1.45).TextColor(k.Ink).Wrap().Width(w - 80)
				frButton(c, k, "Stop", false, false, func() {
					if run.card != "" {
						s.typeKeys(run.card, "\x03")
					}
				})
			})
		}
		if run.err != "" {
			ui.Text(c, run.err).Font(Mono).FontSize(13).LineHeight(1.45).TextColor(ui.Hex("#b3392f")).Wrap().Width(w).Margin(12, 0, 0, 0)
		}
		if run.card != "" {
			// .fr-setup: 16 above; its title 11.5px, 6 above the screen.
			ui.Text(c, "Installing here. It may ask you a question.").Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).Margin(16, 0, 6, 0)
			// Its own screen, fitted to the box (SetupScreen.tsx).
			ui.Box(c).Size(w, 200).Radius(k.R(8)).Clip().Background(TermTheme(m17SetupScreen, false).Background).Children(func() {
				s.m17SetupPane(c, k, run.card, w, 200, run.asking == "password")
			})
		}
	}
	s.accountWays(c, k, w)
	s.devicesGuide(c, k, w, "On that computer, use Connect an AI account above.")
	s.remoteRowsView(c, k, w)
	open := f.rows != nil && mayContinue(f.rows)
	ui.Row(c).Width(w).Gap(10).Margin(20, 0, 0, 0).AlignItems(ui.Center).Children(func() {
		frButton(c, k, "Continue", true, !open, s.onward)
		frButton(c, k, "Check again", false, false, s.checkComputer)
		if f.rows != nil && !open {
			ui.Text(c, "Install one of the tools that run agents to start your first one.").Font(Mono).FontSize(13).LineHeight(1.45).TextColor(k.Muted).Wrap().Width(w - 330)
			frButton(c, k, "Skip for now", false, false, s.onward)
		}
	})
}

// frRowData is one line of the tool check (.fr-row) or of a way in (.fr-access-row).
type frRowData struct {
	state, name, does string
	note              *string
	optional          bool
	word              string
	fix               *struct {
		Label string `json:"label"`
		Line  string `json:"line"`
	}
	held bool
	// bare drops the dot and the state word: .fr-access-row is the tool's block and its button.
	bare   bool
	button func(c *ui.Context, k Ink)
}

// frRow is .fr-row: a 10px dot, the tool's name and what it does, and what can be done about it.
func (s *Store) frRow(c *ui.Context, k Ink, w float32, r frRowData) {
	ui.Column(c).Width(w).Children(func() {
		// .fr-access-row's hairline is above it; .fr-row's is under.
		if r.bare {
			ui.Box(c).Width(w).Height(1).Background(k.Hair2)
		}
		// On a phone the words have the row's width and the presses stand under them: side by side, the
		// presses kept theirs and the words were set a letter to a line.
		narrow := w < frRowNarrowW
		row := ui.Row(c).FillWidth().MinHeight(52).Padding(8, 0).Gap(12).AlignItems(ui.Center).Label("Tool " + r.name)
		if narrow {
			row.Wrap()
		}
		row.Children(func() {
			if !r.bare {
				// The dot's grid column is 10 wide; the dot is 8 in it.
				ui.Box(c).Width(10).Children(func() {
					dot := ui.Box(c).Size(8, 8).Radius(k.R(4)).Background(k.Muted.Alpha(.45))
					switch r.state {
					case "found":
						dot.Background(ui.Hex("#3c8a5c"))
					case "missing":
						dot.Background(ui.Transparent).InsetShadow(0, 0, 0, 1.5, k.Muted)
					}
				})
			}
			// MyGo sets JetBrains Mono a pixel lower in its line than Chrome: the
			// text blocks sit 2px taller at the foot (the row gives back 1 at each
			// end), so the same row centres them one higher.
			words := ui.Column(c).Grow(1).MinWidth(0).Padding(0, 0, 2, 0)
			// In a row that wraps the words are given their width: filling it, they took the narrowest they could.
			across := func(e ui.Element) ui.Element { return e.FillWidth() }
			if narrow {
				room := w
				if !r.bare {
					room -= 22 // the dot's column
				}
				words.Width(room)
				across = func(e ui.Element) ui.Element { return e.Width(room) }
			}
			words.Children(func() {
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Text(c, r.name).Font(Mono).FontSize(13).LineHeight(1.45).FontWeight(600).TextColor(k.Ink).NoWrap()
					if r.optional {
						ui.Text(c, "Optional").Font(Mono).FontSize(10.5).LineHeight(1.45).TextColor(k.Muted).NoWrap()
					}
				})
				if r.does != "" {
					across(ui.Text(c, r.does).Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).Wrap())
				}
				if r.note != nil && *r.note != "" {
					across(ui.Text(c, *r.note).Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Ink).Wrap())
				}
			})
			if r.bare {
				if r.button != nil {
					r.button(c, k)
				}
				return
			}
			ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
				if r.word != "" {
					ui.Text(c, r.word).Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).NoWrap().Padding(0, 0, 2, 0)
				}
				if r.fix != nil {
					line, label := r.fix.Line, r.fix.Label
					if s.setupRun != nil && s.setupRun.running && s.setupRun.line == line {
						label = "Working…"
					}
					b := frFix(c, k, label, r.fix.Label+": "+r.name, r.held, func() { s.runSetupLine(line) })
					b.Label(r.fix.Label + ": " + r.name)
				}
			})
		})
		if !r.bare {
			ui.Box(c).Width(w).Height(1).Background(k.Hair2)
		}
	})
}

// frRowNarrowW is the width under which a row's presses stand under its words.
const frRowNarrowW = 480

// frFix is .fr-fix: a 32px pill, the card's face under a hairline, 11.5px.
func frFix(c *ui.Context, k Ink, label, name string, disabled bool, do func()) ui.Element {
	b := ui.Box(c).Height(32).MaxWidth(220).Padding(0, 12).Radius(k.R(999)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Label(name).Children(func() {
		ui.Text(c, label).Font(Mono).FontSize(11.5).TextColor(k.Ink).NoWrap().Padding(0, 0, 2, 0)
	})
	if disabled {
		b.Opacity(0.55)
	} else {
		tapFeel(b.OnClick(do), k.Ink, k.R(999))
	}
	return b
}

func (s *Store) firstScreen(c *ui.Context, k Ink, w float32) {
	f := s.first
	ui.Text(c, "What should your agent do?").Font(k.face()).FontSize(30).FontWeight(500).LineHeight(1.2).TextColor(k.Ink).Wrap().Width(w)
	ui.Text(c, "It can read, change and run files in the folder you choose, without stopping to ask. You can watch every step.").
		Font(Sans).FontSize(14).LineHeight(1.5).TextColor(k.Muted).Wrap().Width(w).Margin(8, 0, 22, 0)
	tapFeel(ui.Row(c).Width(w).Height(52).Padding(8, 16).Gap(12).Radius(k.R(12)).Background(k.Card).AlignItems(ui.Center).Label("Choose a folder").
		OnClick(s.chooseFolder), k.Ink, k.R(12)).Children(func() {
		if f.folder == "" {
			ui.Text(c, "Choose a folder").Font(Sans).FontSize(14).FontWeight(600).TextColor(k.Ink)
			return
		}
		ui.Text(c, "Folder").Font(Sans).FontSize(11.5).TextColor(k.Muted)
		ui.Column(c).Grow(1).MinWidth(0).Children(func() {
			ui.Text(c, filepath.Base(f.folder)).Font(Sans).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine().Width(w - 160)
			ui.Text(c, f.folder).Font(Sans).FontSize(11).TextColor(k.Muted).SingleLine().Width(w - 160)
		})
		ui.Text(c, "Change").Font(Sans).FontSize(11.5).TextColor(k.Muted)
	})
	if f.folder != "" {
		ui.Text(c, "This workspace is now called "+filepath.Base(f.folder)+".").Font(Sans).FontSize(12).TextColor(k.Muted).Margin(8, 0, 0, 0)
	}
	problem := f.problem
	if problem == "" && f.task != nil && f.task.State == "returned" && f.task.Why != nil {
		problem = *f.task.Why
	}
	if problem == "" && f.rows != nil && !mayContinue(f.rows) {
		problem = "Install one of the tools that run agents to start your first one."
	}
	if problem != "" {
		ui.Text(c, problem).Font(Sans).FontSize(12).TextColor(ui.Hex("#b3392f")).Wrap().Width(w).Margin(12, 0, 0, 0)
		if f.task != nil && f.task.State == "returned" {
			if f.task.Fix != "" {
				ui.Text(c, f.task.Fix).Font(Sans).FontSize(12).TextColor(k.Muted).Wrap().Width(w).Margin(6, 0, 0, 0)
			}
			if len(f.task.Lines) > 0 {
				ui.Text(c, joinLines(f.task.Lines)).Font(Mono).FontSize(11).TextColor(k.Ink).Wrap().Width(w).Padding(8).Background(k.Paper2).Radius(k.R(6)).Margin(6, 0, 0, 0)
			}
		}
	}
	// The words: the first task's box, Enter starts it.
	draft := s.draftOf("first-task")
	ui.Row(c).Width(w).Height(48).Padding(0, 6, 0, 16).Gap(8).Radius(k.R(24)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		AlignItems(ui.Center).Margin(18, 0, 0, 0).Children(func() {
		in := imeTextInputBase(c.Key("first-task"), draft).Placeholder("Describe the task…").Font(Mono).FontSize(13).
			TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).MinWidth(60).Label("First task").AutoFocus().Disabled(f.busy)
		if in.Submitted() {
			s.startFirstAgent()
		}
		label := "Start"
		if f.busy {
			label = "Starting…"
		}
		frButton(c, k, label, true, f.busy || *draft == "", s.startFirstAgent)
	})
	ui.Text(c, "Try one of these, or type your own").Font(Sans).FontSize(11.5).TextColor(k.Muted).Margin(22, 0, 8, 0)
	for _, t := range exampleTasks {
		tapFeel(ui.Box(c).Width(w).Height(40).Padding(0, 14).Radius(k.R(10)).Background(k.Card).AlignItems(ui.Start).Justify(ui.Center).Margin(0, 0, 8, 0).
			Label(t).OnClick(func() { *draft = t }), k.Ink, k.R(10)).Children(func() {
			ui.Text(c, t).Font(Sans).FontSize(13).TextColor(k.Ink)
		})
	}
	ui.Row(c).Width(w).Gap(10).Margin(12, 0, 0, 0).Children(func() {
		frButton(c, k, "Check this computer again", false, false, func() {
			f.recheck = true
			s.checkComputer()
		})
		frButton(c, k, "Look around first", false, false, func() { f.away = true })
	})
}

var waitCopy = map[string][2]string{
	"starting": {"%s is starting", "Your task goes in the moment it is ready."},
	"choice":   {"%s has a question first", "Answer it below with the arrow keys and Enter. Your task goes in right after."},
	"sign-in":  {"Sign in to %s", "Follow the steps below. A browser may open. Your task goes in right after."},
	"consent":  {"%s asks before it works on its own", "It will run commands without stopping for your approval. To go on, press ↓, then Enter, on Yes, I accept. No, exit closes it and brings your words back."},
}

func (s *Store) firstWait(c *ui.Context, k Ink, w float32) {
	t := s.first.task
	copy, ok := waitCopy[t.Wait]
	if !ok {
		copy = waitCopy["starting"]
	}
	ui.Text(c, fmt.Sprintf(copy[0], t.Harness)).Font(k.face()).FontSize(30).FontWeight(500).LineHeight(1.2).TextColor(k.Ink).Wrap().Width(w)
	ui.Text(c, copy[1]).Font(Sans).FontSize(14).LineHeight(1.5).TextColor(k.Muted).Wrap().Width(w).Margin(8, 0, 22, 0)
	if t.Wait != "starting" && t.Wait != "" {
		ui.Box(c).Size(w, 320).Radius(k.R(8)).Clip().Margin(16, 0, 0, 0).Children(func() {
			lt := s.termOf(&FleetAgent{ID: t.ID}, k)
			if lt.Err == nil {
				lt.Scr.View(c.Key("first-wait-"+t.ID), t.Harness+"'s terminal")
			}
		})
	}
	ui.RichText(c, ui.Span{Text: "Your task ", Font: Sans, Size: 13, Color: k.Muted}, ui.Span{Text: t.Words, Font: Sans, Size: 13, Color: k.Ink}).
		Wrap().Width(w).Margin(16, 0, 0, 0)
	ui.Row(c).Width(w).Gap(10).Margin(20, 0, 0, 0).Children(func() {
		if t.Wait == "sign-in" {
			frButton(c, k, "No account? Use your own endpoint", true, false, func() {
				s.discardFirstTask()
				s.first.recheck = true
				s.checkComputer()
			})
		}
		frButton(c, k, "Change my task", false, false, s.discardFirstTask)
	})
}

func joinLines(lines []string) string {
	out := ""
	for i, l := range lines {
		if i > 0 {
			out += "\n"
		}
		out += l
	}
	return out
}

var _ = context.Background
