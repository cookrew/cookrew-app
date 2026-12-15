package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// P4 · nodes/AgentAvatar.tsx and nodes/TurnView.tsx as a roster row draws
// them: the agent's ink face carrying its status, and the turn block under its
// name — the question it was asked, the newest tool call, what it says now or
// the word ready. The row's own chrome (chips, meta, recover) is AgentRow's,
// not these parts'.
//
// The ink faces are the renderer's own (avatars.json, look.go · FaceOf), inked
// at the small weight a 24px box takes, exactly as zoom/InkAvatar.tsx does.

// p4InkStatusOfRow is ink-status.ts · inkStatusOfRow: a finished turn ticks
// only while its reply is unread; once looked at it is idle, and so is quiet.
func p4InkStatusOfRow(phase string, unread bool) string {
	switch phase {
	case "done":
		if unread {
			return "done"
		}
		return "idle"
	case "quiet":
		return "idle"
	}
	return phase
}

// p4Avatar is AgentAvatar: AgentFace, 24 across, its status drawn and moving in it.
func (s *Store) p4Avatar(c *ui.Context, k Ink, id, harness, status string, orch bool) ui.Element {
	return ui.Box(c).Size(24, 24).Key("agent-avatar-" + id).Children(func() {
		s.agentFace(c, k, id, harness, status, orch, 24, "small")
	})
}

// p4AgentPhase is agent-rows.ts · phaseOf: the roster's own phase word for an
// agent, read off its activity, whether it is still active, and whether a turn
// is on file. Idle with a turn behind it is a done turn; nothing at all is
// quiet (one of the agents that have never run here).
func p4AgentPhase(a *Activity, active bool, tv *TurnView) string {
	if !active {
		return "offline"
	}
	hasTurn := a != nil && (a.Prompt != nil || a.Reply != nil)
	if a == nil {
		if tv == nil {
			return "quiet"
		}
		return "done"
	}
	if !hasTurn {
		for _, l := range a.Lines {
			if jsTrim(l) != "" {
				hasTurn = true
				break
			}
		}
	}
	if (a.Phase == "replied" || a.Phase == "idle") && m17TurnFailure(a.Reply, a.Lines) != nil {
		return "failed"
	}
	switch a.Phase {
	case "thinking":
		return "working"
	case "waiting":
		return "waiting"
	case "replied":
		return "done"
	case "idle":
		if !hasTurn {
			return "quiet"
		}
		return "done"
	}
	return "quiet"
}

// p4RowHit is the checkpoint a search matched: T{n}, then its words
// (AgentRow.tsx · ags-hit).
func p4RowHit(c *ui.Context, k Ink, hit source.BoardTurn) {
	ui.RichText(c,
		ui.Span{Text: fmt.Sprintf("T%d", hit.TurnIndex), Font: k.mono(), Size: 8, Weight: 600, Color: k.Muted},
		ui.Span{Text: " " + hit.Snippet, Font: k.mono(), Size: 11, Color: k.Muted},
	).FillWidth().MinWidth(0).LineHeight(1.35).SingleLine()
}

// p4TurnBlock is TurnView.tsx in the roster's skin (agent-roster.css): the
// title, the question, the newest tool call, what it says now, words waiting.
// A shell with nothing tracked says Ready, or its last line when it has one.
func (s *Store) p4TurnBlock(c *ui.Context, k Ink, tv TurnView) ui.Element {
	return ui.Column(c).FillWidth().MinWidth(0).Gap(3).Children(func() {
		if tv.Ask == nil && tv.Latest == nil && tv.Title == nil && len(tv.Tools) == 0 {
			if tv.Tail == nil {
				p4Ready(c, k)
			} else {
				p4Latest(c, k, Latest{Text: *tv.Tail, Tone: "done"})
			}
			p4Pending(c, k, tv.PendingInput)
			return
		}
		if tv.Title != nil {
			ui.Text(c, *tv.Title).Font(Sans).FontSize(13.5).FontWeight(700).LineHeight(1.3).TextColor(k.Ink).SingleLine()
		}
		if tv.Ask != nil {
			p4You(c, k, *tv.Ask)
		}
		if len(tv.Tools) > 0 {
			p4Tools(c, k, tv.Tools)
		}
		if tv.Latest != nil {
			p4Latest(c, k, *tv.Latest)
		} else {
			p4Ready(c, k)
		}
		p4Pending(c, k, tv.PendingInput)
	})
}

// p4You is .vi-you: "You:" in the seal's brown, the question in muted mono,
// one line.
func p4You(c *ui.Context, k Ink, ask string) ui.Element {
	return ui.Box(c).FillWidth().Height(16.675).AlignItems(ui.Start).Children(func() {
		p4Line(c, ui.RichText(c,
			ui.Span{Text: "You:", Font: k.mono(), Size: 11.5, Weight: 600, Color: k.SealText},
			ui.Span{Text: " " + ask, Font: k.mono(), Size: 11.5, Color: k.Muted},
		).FillWidth().MinWidth(0).LineHeight(1.45).SingleLine())
	})
}

// p4Line lifts one line of text the 2 DIPs MyGo sets it lower than the
// renderer does: MyGo hangs a line's baseline from the font's own ascent,
// where the renderer centres the line's content in its line box.
func p4Line(c *ui.Context, e ui.Element) ui.Element {
	_ = c
	return e.Margin(-2, 0, 0, 0)
}

// p4Tools is .vi-tools: the trail; a roster row has no room for it, so only
// the newest call survives (agent-roster.css hides .older).
func p4Tools(c *ui.Context, k Ink, tools []string) {
	call := tools[len(tools)-1]
	ui.Row(c).FillWidth().Height(14).MinWidth(0).AlignItems(ui.Center).Children(func() {
		k.CrGlyph(c, p4ToolGlyph(call), k.SealText, 11)
		ui.Text(c, " "+call).Font(k.mono()).FontSize(10.5).LineHeight(1.33).TextColor(k.InkSoft).MinWidth(0).SingleLine()
	})
}

// p4ToolGlyph is TurnView.tsx · toolGlyph: the mark the trail gives a call.
var p4ToolGlyphs = []struct {
	re   string
	icon string
}{
	{"bash", "bash"}, {"read", "note"}, {"write", "note"}, {"edit", "note"}, {"update", "note"}, {"create", "note"}, {"notebookedit", "note"},
	{"grep", "search"}, {"glob", "search"}, {"search", "search"}, {"find", "search"},
	{"web", "browser"},
	{"task", "agent"}, {"agent", "agent"},
}

func p4ToolGlyph(call string) string {
	low := strings.ToLower(call)
	for _, g := range p4ToolGlyphs {
		if strings.HasPrefix(low, g.re) {
			return g.icon
		}
	}
	return "dot"
}

// p4Latest is .vi-latest: a dot that pulses while it is not done, then its
// words — ink-soft when done, the seal's brown while working, the rose when it
// needs you.
func p4Latest(c *ui.Context, k Ink, l Latest) ui.Element {
	col, weight := k.InkSoft, 500
	switch l.Tone {
	case "working":
		col, weight = k.SealText, 600
	case "waiting":
		col, weight = k.Wait, 700
	}
	return ui.Box(c).FillWidth().Height(18.125).AlignItems(ui.Start).Children(func() {
		ui.Row(c).FillWidth().MinWidth(0).LineHeight(1.45).Gap(6).AlignItems(ui.Center).Margin(-1, 0, 0, 0).Children(func() {
			if l.Tone != "done" {
				ui.Box(c).Size(7, 7).Radius(k.R(3.5)).Background(col).Margin(0, 7, 0, 0)
			}
			ui.Text(c, l.Text).Font(Sans).FontSize(12.5).FontWeight(weight).TextColor(col).Grow(1).MinWidth(0).SingleLine()
		})
	})
}

// p4Ready is .vi-ready: the word a turn block carries when nothing has been
// said yet.
func p4Ready(c *ui.Context, k Ink) {
	ui.Text(c, "Ready").Font(Sans).FontSize(13).FontWeight(700).LineHeight(1.45).TextColor(k.InkSoft).SingleLine()
}

// p4Pending is .vi-pending: words of the owner's the agent has not taken yet.
func p4Pending(c *ui.Context, k Ink, text *string) {
	if text == nil || *text == "" {
		return
	}
	ui.RichText(c,
		ui.Span{Text: "typing:", Font: k.mono(), Size: 10.5, Weight: 600, Color: k.Muted},
		ui.Span{Text: " " + *text, Font: k.mono(), Size: 10.5, Color: k.Muted},
		ui.Span{Text: "▍", Font: k.mono(), Size: 10.5, Color: k.SealText},
	).FillWidth().MinWidth(0).LineHeight(1.45).SingleLine()
}

// p4RowMeta is the meta line under a roster row's turn (AgentRow's own, drawn
// so the block above it keeps its place): PHASE, turns, how long ago.
func p4RowMeta(c *ui.Context, k Ink, phase string, turns int, ago string) {
	col := k.Muted
	if phase == "working" {
		col = k.SealText
	} else if phase == "waiting" {
		col = k.Wait
	}
	ui.Row(c).FillWidth().Height(10).Gap(8).AlignItems(ui.Center).Margin(2, 0, 0, 0).Children(func() {
		ui.Text(c, p4PhaseWord(phase)).Font(k.mono()).FontSize(8).LetterSpacing(k.track(.08)).TextColor(col).NoWrap()
		if turns > 0 {
			ui.Text(c, fmt.Sprintf("%d CK", turns)).Font(k.mono()).FontSize(8).LetterSpacing(k.track(.08)).TextColor(k.Muted).NoWrap()
		}
		if ago != "" {
			ui.Text(c, ago).Font(k.mono()).FontSize(8).LetterSpacing(k.track(.08)).TextColor(k.Muted).NoWrap()
		}
	})
}

// p4AgoLabel is AgentRow.tsx · agoLabel over sortKeyOf: how long since the turn
// in hand began (working, waiting), or since the last output (anything else).
func p4AgoLabel(a *Activity) string {
	if a == nil {
		return ""
	}
	var at float64
	if a.Phase == "thinking" || a.Phase == "waiting" {
		if a.TurnStartedAt != nil {
			at = *a.TurnStartedAt
		}
	}
	if at == 0 {
		at = a.UpdatedAt
	}
	if at == 0 {
		return ""
	}
	mins := int(time.Since(time.UnixMilli(int64(at))).Minutes())
	if mins < 0 {
		mins = 0
	}
	switch {
	case mins < 1:
		return "now"
	case mins < 60:
		return fmt.Sprintf("%dm", mins)
	}
	hours := mins / 60
	if hours < 24 {
		return fmt.Sprintf("%dh", hours)
	}
	return fmt.Sprintf("%dd", hours/24)
}

// p4PhaseWord is AgentRow's PHASE_LABEL: what a row calls its agent's state.
func p4PhaseWord(phase string) string {
	switch phase {
	case "working":
		return "WORKING"
	case "waiting":
		return "NEEDS YOU"
	case "failed":
		return "FAILED"
	case "done":
		return "DONE"
	case "offline":
		return "OFFLINE"
	case "quiet":
		return "QUIET"
	}
	return Caps(phase)
}

// p4BoardAgentRow is AgentRow, the part P4 owns: the face at 24 and the turn
// block beside it, laid out as the renderer lays a row out (padding 8 10, 9
// between the face and the words, 3 between the words' own lines) so the two
// stand at the same pixels.
func (s *Store) p4BoardRowBody(c *ui.Context, k Ink, r boardRow, tv *TurnView, extra func(*ui.Context)) ui.Element {
	var act *Activity
	if a, ok := s.Activity[r.id]; ok {
		act = &a
	}
	phase := p4AgentPhase(act, r.active, tv)
	// A done row ticks only while its reply is UNREAD (agent-rows.ts · unread:
	// the activity said replied and has not gone idle since).
	unread := act != nil && act.Phase == "replied"
	return ui.Row(c).FillWidth().Padding(8, 10).Gap(9).AlignItems(ui.Start).Children(func() {
		if r.role != "" {
			RoleAvatar(c, k, r.role, 24).Label("role " + r.role)
		} else {
			s.p4Avatar(c, k, r.id, HarnessOf(r.preset), p4InkStatusOfRow(phase, unread), r.orch)
		}
		ui.Column(c).Grow(1).MinWidth(0).Gap(3).Children(func() {
			ui.Row(c).FillWidth().Height(18).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, r.name).Font(k.mono()).FontSize(12.5).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1)
				if extra != nil {
					extra(c)
				}
			})
			if r.brief != "" {
				ui.Text(c, r.brief).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.Ink).SingleLine()
			}
			if tv != nil {
				s.p4TurnBlock(c, k, *tv)
			} else if r.detail != "" {
				ui.Text(c, r.detail).Font(Sans).FontSize(12.5).TextColor(k.InkSoft).SingleLine()
			}
			if r.turn != nil {
				p4RowHit(c, k, *r.turn)
			}
			turns, ago := 0, ""
			if act != nil {
				turns, ago = act.TurnCount, p4AgoLabel(act)
			}
			p4RowMeta(c, k, phase, turns, ago)
		})
	})
}

// p4RowTurn is the turn block a roster row shows: the model the roster reads
// of its agent's activity, or nil when there is nothing tracked at all.
func (s *Store) p4RowTurn(r boardRow) *TurnView {
	a, ok := s.Activity[r.id]
	if !ok {
		return nil
	}
	tv := TurnViewOf(&a)
	return &tv
}

// p4Nudge lifts a line the DIPs MyGo sets its ink below the renderer's own.
var p4Nudge float32 = -2

var _ = fmt.Sprintf

// p4ExternalOpenMode is shared/external-url.ts · externalOpenMode: what the
// "open in browser" affordance is on this surface — a button through the
// desktop's opener (disabled rather than gone on a page that cannot be handed
// over, so the header does not reflow on first navigation), a real anchor on a
// phone (a genuine gesture is what lets OS deep links fire), or nothing.
func p4ExternalOpenMode(canBridge bool, url string) string {
	if canBridge {
		if m17CanonicalExternalURL(url) != "" {
			return "bridge"
		}
		return "disabled"
	}
	// A phone's anchor is a WEB page only: a file: path names a file on a
	// machine it is not sitting at (external-url.ts · isWebUrl).
	if href := m17CanonicalExternalURL(url); strings.HasPrefix(href, "http://") || strings.HasPrefix(href, "https://") {
		return "anchor"
	}
	return "hidden"
}

// p4ExternalButton is nodes/OpenExternal.tsx on the desktop: the card's
// "open in your browser", 22×18 as the ✕ beside it (card-close), muted, in the
// bridge's mode.
func (s *Store) p4ExternalButton(c *ui.Context, k Ink, raw string) ui.Element {
	mode := p4ExternalOpenMode(true, raw)
	href := m17CanonicalExternalURL(raw)
	label := "Open in your browser"
	b := ui.Box(c).Size(22, 18).AlignItems(ui.Center).Justify(ui.Center).Key("card-external").Label(label).Tooltip(label)
	if mode == "disabled" {
		b = b.Opacity(0.45)
	}
	return b.OnClick(func() {
		if href == "" {
			return
		}
		go mygo.Shell.OpenExternal(href)
	}).Children(func() {
		// The mark sits in the button's 4 DIP padding; MyGo's SVG raster
		// rounds its own inset a pixel in from the renderer's, so it is placed
		// where the renderer puts it rather than centred.
		k.CrGlyph(c, "external", k.Muted, 14).Absolute().Left(3).Top(2)
	})
}

// p4CardClose is CardClose.tsx: the ✕ a card's head carries, in the close
// button's clothes (card-close: 22×18, muted, the rose on hover).
func p4CardClose(c *ui.Context, k Ink, id string, close func()) ui.Element {
	label := "Close this card"
	return ui.Box(c).Size(22, 18).AlignItems(ui.Center).Justify(ui.Center).Key("card-close-" + id).Label(label).Tooltip(label).
		OnClick(func() {
			if close != nil {
				close()
			}
		}).Children(func() {
		k.CrGlyph(c, "close", k.Muted, 14)
	})
}

// p4Slot is what a sealed slot shows: the name, what the store holds for it
// (never the value), and the words an error would take its place with.
type p4Slot struct {
	Name   string
	Entry  *source.SecretListing
	Value  string
	Served bool
	Busy   bool
	Err    string
}

// p4SecretSlot is nodes/SecretSlot.tsx: the only password field in Cookrew.
// A note line `🔒 <name>` is a slot (shared/secret-slot.ts); the block draws
// the name, the field, SEAL, what the store holds, how agents read it, and the
// "served sessions may read" toggle (off by default). The value goes to the
// store and to nothing else: never the note body, never back to the page.
func (s *Store) p4SecretSlot(c *ui.Context, k Ink, v p4Slot) ui.Element {
	col := k.NoteText
	with := func(o float32) ui.Color { return ui.RGBA(col.R, col.G, col.B, o) }
	state := secretCopy.empty
	if v.Entry != nil {
		mark := "✗"
		if v.Entry.Served {
			mark = "✓"
		}
		state = secretCopy.set + " · " + sealedWhen(v.Entry.UpdatedAt, time.Now()) + " · served " + mark
	}
	if v.Err != "" {
		state = v.Err
	}
	placeholder := "paste the secret"
	if v.Entry != nil {
		placeholder = "paste to replace"
	}
	sealLabel := secretCopy.seal
	if v.Busy {
		sealLabel = secretCopy.sealing
	}
	servedWord := secretCopy.off
	if v.Served {
		servedWord = secretCopy.on
	}
	// The renderer's grid: name, field, SEAL on one row (27 high, the
	// button's), then state, how and the toggle across all three columns,
	// 4 apart (styles.css · .cr-secret-slot, the ink skin's 1px rules).
	return ui.Column(c).FillWidth().Gap(4).Key("secret-slot-" + v.Name).Children(func() {
		ui.Row(c).FillWidth().Height(27).Gap(8).AlignItems(ui.Center).Children(func() {
			// "🔒 <name>" as the renderer sets it: MyGo drops the space after the
			// lock, so the name stands its width (6 DIPs at 12) apart.
			ui.Row(c).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "🔒").Font(k.mono()).FontSize(12).FontWeight(700).TextColor(col).NoWrap()
				ui.Text(c, v.Name).Font(k.mono()).FontSize(12).FontWeight(700).TextColor(col).NoWrap().Margin(0, 0, 0, 6)
			})
			ui.Row(c).Grow(1).MinWidth(0).Height(24).Padding(3, 6).Border(1, col).Background(k.Card).AlignItems(ui.Center).Children(func() {
				if v.Value != "" {
					ui.Text(c, v.Value).Font(k.mono()).FontSize(12).TextColor(k.Ink).SingleLine()
				} else {
					ui.Text(c, placeholder).Font(k.mono()).FontSize(12).TextColor(k.Muted).SingleLine()
				}
			}).Label(secretCopy.secret + " " + v.Name)
			crButton(c, k, sealLabel, false, v.Busy || v.Value == "", nil)
		})
		ui.Box(c).FillWidth().Height(10).Margin(-1, 0, 0, 0).Children(func() {
			ui.Text(c, state).Font(k.mono()).FontSize(8).TextColor(with(0.7)).SingleLine()
		})
		ui.Text(c, secretCopy.how).Font(Sans).FontSize(10.5).FixedLineHeight(13).TextColor(with(0.75)).MaxLines(3)
		ui.Row(c).FillWidth().Height(19).Gap(9).AlignItems(ui.Center).Margin(1, 0, 0, 0).Children(func() {
			p4Checkbox(c, k, v.Served).Margin(0, 0, 0, 4)
			ui.Text(c, secretCopy.served+" — "+servedWord).Font(Sans).FontSize(11).TextColor(col).SingleLine()
		})
	})
}

// p4Tick is the tick Chrome draws in a checked box, on its 13 DIP grid.
var p4Tick = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 13 13"><path d="M3.2 7 L5.4 9.1 L9.9 3.4" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`))

// p4Checkbox is the page's own <input type="checkbox"> as Chrome paints it
// unstyled: a 13 DIP box, rounded 2, grey-ringed when off; the accent blue with
// a white tick when on.
func p4Checkbox(c *ui.Context, k Ink, on bool) ui.Element {
	if !on {
		return ui.Box(c).Size(13, 13).Radius(k.R(2)).Border(1, ui.Hex("#767676")).Background(ui.Hex("#ffffff"))
	}
	return ui.Box(c).Size(13, 13).Radius(k.R(2)).Background(ui.Hex("#0075ff")).Children(func() {
		ui.Image(c, p4Tick).Size(13, 13)
	})
}

// crButton is .cr-btn: a pixel-face button on a 2 DIP rule with its own
// offset shadow, cream inside, uppercased.
func crButton(c *ui.Context, k Ink, label string, pressed, disabled bool, click func()) ui.Element {
	// The ink skin's .cr-btn: a 1px rule, rounded 6, no offset shadow.
	b := ui.Box(c).Height(27).Padding(6, 10).Background(k.Card).Border(1, k.Rule).Radius(k.R(6)).AlignItems(ui.Center).Justify(ui.Center)
	if pressed {
		b = b.Background(k.GoldSoft)
	}
	if disabled {
		b = b.Opacity(0.35)
	}
	return b.Key("cr-btn-" + label).Label(label).OnClick(func() {
		if click != nil && !disabled {
			click()
		}
	}).Children(func() {
		ui.Text(c, k.caps(label)).Font(k.mono()).FontSize(9.5).LetterSpacing(k.track(.76)).TextColor(k.Ink).NoWrap()
	})
}
