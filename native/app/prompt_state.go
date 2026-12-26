package app

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The global prompt's state (prompt/GlobalPrompt.tsx): who the words go to,
// the new agent's harness and tune, the tools, the picker, the toast and the
// answers to a waiting agent's menu. The rules are prompt_words.go,
// prompt_who.go, prompt_wait.go; the view is prompt_box.go.

const newDraftKey = "+new"

type promptBox struct {
	// fullOpened is the agent in full the dock's box last opened for (full_active.go · fullBoxSync).
	fullOpened string
	// narrow is a phone's width (global-prompt.css · max-width 700): the pill one row, the tray floating.
	narrow bool
	// overLead is what the pill takes left of the box on a phone, as this frame lays it out: the
	// agent's own menu over the box reaches over it, so its options are not cut to the box's width.
	overLead float32
	// termKeys is the tray keys' one gesture (p8_term_keys.go).
	termKeys termKeyRow
	// tipSince is when the pointer came to rest on the folded face; tipGone, a press took its tip.
	tipSince time.Time
	tipGone  bool
	open     bool // folded at the stops until opened; an agent's full view holds it open
	// inRef is the words' field: the box's ring is the seal's while it has the focus
	// (global-prompt.css · .cr-prompt:focus-within).
	inRef ui.Ref
	// boxRef is the box: the "@…" list stands over the words' field, found from the box as last laid out.
	boxRef ui.Ref
	// tuneX is the new agent's tune chip's left, from the box's, as last drawn: its menu rises from there.
	tuneX, boxX float32
	tuneDrawn   bool // tuneX is known: on a phone the chip stands left of the box, where it is negative
	// pinned: an agent in the box (or its full view) held it open; once it can fold again it starts folded.
	pinned bool
	// trayUp: a phone's tray floats over the pill, as the last frame drew it (the bar card's floor).
	trayUp bool
	// faceFocus: Esc folded the box; the face that comes back takes the focus.
	faceFocus bool

	// released lets go of an agent (prompt-target.ts · Release) while the view stays where it was;
	// standIn is a pick (or a made agent) until the zoom's next deliberate move.
	released, releasedViewed, releasedAt string
	standIn, standAt                     string

	presets      []source.Preset
	presetsAsked bool
	// presetsAgain: after a failed read, not before this (a refusal asked every frame was ~3.5 reads/s).
	presetsAgain time.Time
	harness      string
	tunes        map[string]LaunchTune // each harness keeps its own pick
	tuneOpen     bool
	// tuneQuery, tuneAll: the new agent's model list's search and fold, as ModelList keeps them;
	// both start fresh each time the menu opens.
	tuneQuery string
	tuneAll   bool

	toolsPick  *bool
	toolsSaved bool
	toolsSet   bool
	toolsFor   string // the agent and its waiting the pick was made for

	who      bool
	whoQuery string
	whoAt    string

	// caret is the words' caret (runes) as the field was last built, for the words caretFor: an
	// "@…" or "#…" is read up to it, wherever in the words it stands (prompt_suggest.go · toCaret).
	caret    int
	caretFor string
	// enterSend: Enter (no Shift) in the words, between frames: the next build sends them.
	enterSend bool
	// grow is how much taller than one line the words stood last frame: the box grows up by it,
	// and the chat page and an agent's full view leave that much more room under them.
	grow float64
	// grownFor is the words grow was measured for (as painted); growTries how many frames were asked
	// for to measure growTriedFor (prompt_input.go).
	grownFor, growTriedFor string
	growTries              int
	growMoved              bool // the last paint changed grow: the box has not settled yet

	// The "@…" / "#…" list (prompt_suggest.go): the pending name it was opened for, the row ⏎
	// takes, the draft Esc put it away at, and a tapped name the field takes as it is built.
	suggestFor    string
	suggestSel    int
	dismissed     bool
	dismissedAt   string
	suggestTaking bool
	// atTake is an "@Name" a long press on an agent puts in at the caret next frame (agentHold).
	atTake      string
	suggestTake string
	// suggestKind is the taken row's kind: "new" is a harness, a new agent's (prompt_suggest.go).
	suggestKind string
	// newPick: "@" picked a new agent's harness on the chat page, whose box speaks to nobody; its
	// words make that agent rather than wait at the foot (loose_words.go), until sent or ×.
	newPick bool

	busy  bool
	err   string
	errAt time.Time
	toast *sentToast

	answers map[string]*waitAnswer
	// waitShown is the menu last shown over the box, kept while it fades out (prompt_menus.go · waitOver).
	waitShown *waitShown
	failed    string
	failAt    time.Time
	failedOf  string // whose answer it was, for its block on the chat page
	waitKey   string // the draft as last seen, for a row's key typed into an empty box

	itemLeftOut string

	// The box's words as shown (the draft without its pictures), kept in step by syncShown.
	shown, lastShown, bufFor string
	bufSet                   bool
	// The agent whose line the draft was last put on, the draft then, and whether it was asking (live_line.go · followLine).
	lineTo, lineDraft string
	lineWaited        bool
	// composing: an input method's preedit stood in the words as the field was last built.
	composing         bool
	focus, whoFocused bool

	attaching int
	// dropHeld shows the drop cue as a file drag held over the box or the folded face would
	// (prompt_drop.go; the Tester only drops).
	dropHeld bool
	// dropWords are words dropped on the box showing dropFor's draft, for its input to take
	// as an edit of its own, the caret after them (prompt_give.go · takeDroppedWords).
	dropWords, dropFor string
	// starterTake is a pressed starter's brief, for the input to take in place of its words (empty_starters.go).
	starterTake string
	voice       promptVoice
	ear         promptEar
}

type sentToast struct {
	who, words string
	at         time.Time
}

const toastStay = 1800 * time.Millisecond

// promptViewKey is the zoom's deliberate place: a pick or a let-go lasts until it changes.
func (s *Store) promptViewKey() string {
	return strings.Join([]string{s.full, s.card, s.promptItem(), string(rune('0' + s.stop))}, "|")
}

// promptRows is the crew as the picker draws them, with their latest activity.
func (s *Store) promptRows() []whoRow {
	ws := s.openWorkspace()
	if ws == nil {
		ws = s.frontWorkspace()
	}
	if ws == nil {
		return nil
	}
	rows := make([]whoRow, 0, len(ws.Agents))
	for _, a := range ws.Agents {
		var at float64
		if act, ok := s.Activity[a.ID]; ok {
			at = p2SortKeyOf(act)
		}
		rows = append(rows, whoRow{ID: a.ID, Name: a.Name, Preset: a.Harness, Orch: a.Orch, Status: InkStatus(a.Phase), LastActivityAt: at})
	}
	return rows
}

// promptArtifacts is the workspace's notes and browsers, with the agents wired to each.
// The wires are read twice in all, not once per card (a workspace of 540 cards and 350 wires
// is asked for several times a frame), and the owners share one list's room.
func (s *Store) promptArtifacts() []promptArtifact {
	if s.Workspace == nil {
		return nil
	}
	var out []promptArtifact
	at := map[string]int{}
	for _, n := range s.Workspace.Nodes {
		if n.Kind != "note" && n.Kind != "browser" {
			continue
		}
		if _, dup := at[n.ID]; !dup {
			at[n.ID] = len(out)
		}
		out = append(out, promptArtifact{ID: n.ID, Name: n.Name, Kind: n.Kind})
	}
	if len(out) == 0 {
		return nil
	}
	// A wire's other end is an owner of the artifact at either end; one from an artifact to
	// itself names it once.
	ends := func(visit func(i int, owner string)) {
		for _, cn := range s.Workspace.Connections {
			if i, ok := at[cn.A]; ok {
				visit(i, cn.B)
			}
			if i, ok := at[cn.B]; ok && cn.B != cn.A {
				visit(i, cn.A)
			}
		}
	}
	counts := make([]int, len(out))
	total := 0
	ends(func(i int, _ string) { counts[i]++; total++ })
	room := make([]string, 0, total)
	for i := range out {
		// Each artifact's owners are its own stretch of the room: full, so adding to one
		// copies it and never writes into the next.
		out[i].Owners = room[len(room) : len(room) : len(room)+counts[i]]
		room = room[:len(room)+counts[i]]
	}
	ends(func(i int, owner string) { out[i].Owners = append(out[i].Owners, owner) })
	// Cards that share an id (never in a real workspace) read the same wires.
	for i := range out {
		if first := at[out[i].ID]; first != i {
			out[i].Owners = out[first].Owners
		}
	}
	return out
}

// promptViewed is the agent the view shows: its full view, or an item's latest user.
func (s *Store) promptViewed(rows []whoRow) string {
	// The crew's shelf card (s.card) has its own reply box: only a full view, or an item's user, aims the box
	// (prompt-target.ts · promptTargetOf counts the zoom's card stop, which the native zoom has not yet).
	if s.full != "" {
		return s.full
	}
	// The bar's card of this workspace's agent selects it (bar-pick.ts · barCard.agent;
	// GlobalPrompt.tsx · viewed): the box opens in the bar's place, speaking to it.
	if b := s.m17.bar; b != nil && b.Kind == "agent" && !b.Away && b.Machine == "" {
		return b.ID
	}
	if item := s.promptItem(); item != "" {
		for _, a := range s.promptArtifacts() {
			if a.ID == item {
				return latestUser(a.Owners, rows)
			}
		}
	}
	return ""
}

// promptTo is who the box's words go to ("" = nobody: they make a new agent):
// prompt-target.ts · boxTargetId with releaseAfter; a deliberate move ends a pick and a release.
func (s *Store) promptTo() (string, []whoRow) {
	p, rows, at := &s.pr, s.promptRows(), s.promptViewKey()
	// The Agents page's box only makes new agents: a reply is written in the agent's full view (full_active.go).
	if s.linkedFull() && s.agentsChatOn() {
		return "", rows
	}
	known := func(id string) bool { return slices.ContainsFunc(rows, func(r whoRow) bool { return r.ID == id }) }
	viewed := s.promptViewed(rows)
	if p.released != "" && (p.releasedAt != at || (viewed != "" && viewed != p.releasedViewed && viewed != p.released)) {
		p.released = ""
	}
	shown := viewed
	if p.standIn != "" && p.standAt == at && known(p.standIn) {
		shown = p.standIn
	}
	if shown == "" || !known(shown) || shown == p.released {
		return "", rows
	}
	return shown, rows
}

func (s *Store) promptDraft(to string) *string {
	if to == "" {
		return s.draftOf(newDraftKey)
	}
	return s.draftOf(to)
}

// letGo lets go of an agent until the view moves; the box stays open for a new agent's words.
func (s *Store) letGo(id string) {
	if s.linkedFull() && s.full == id {
		// The box and the full view are one choice: letting go of the agent closes its view.
		s.closeFull()
		s.pr.who, s.pr.open, s.pr.focus, s.pr.pinned = false, true, true, false
		return
	}
	s.pr.released, s.pr.releasedViewed, s.pr.releasedAt = id, s.promptViewed(s.promptRows()), s.promptViewKey()
	s.pr.who, s.pr.open, s.pr.pinned = false, true, false
	s.closeBarCardBut("")
}

func (s *Store) pickAgent(id string) {
	if s.linkedFull() && id != "" {
		// Picking who the box speaks to turns the full view to them (full_active.go).
		s.openFull(id)
		s.pr.who, s.pr.open, s.pr.focus = false, true, true
		s.closeBarCardBut(id)
		return
	}
	s.pr.released, s.pr.standIn, s.pr.standAt, s.pr.who = "", id, s.promptViewKey(), false
	s.closeBarCardBut(id)
}

// closeBarCardBut closes the bar's agent card once the box speaks to someone
// else (keep: the agent it now speaks to, "" for a new one): the card selected
// its agent for the box, and left standing it would say the box still did.
func (s *Store) closeBarCardBut(keep string) {
	if b := s.m17.bar; b != nil && b.Kind == "agent" && !b.Away && b.Machine == "" && b.ID != keep {
		s.m17BarClose()
	}
}

// promptHarnesses is what a new agent can take: the presets, saved teams and the shell left out.
func (s *Store) promptHarnesses() []string {
	// A room member reads no preset list (not a guest route): the sandbox's own harnesses (member_make.go).
	if s.member != nil {
		return roomHarnesses
	}
	var out []string
	for _, p := range s.pr.presets {
		if p.Name == "Shell" || strings.HasPrefix(p.Command, "cookrew call · ") {
			continue
		}
		out = append(out, p.Name)
	}
	if len(out) == 0 {
		out = []string{"Claude Code"}
	}
	return out
}

func (s *Store) askPresets() {
	pr, ok := s.src.(source.Prompting)
	// A room member reads no preset list: it is no guest route, the relay refuses it every time
	// (QA 0.8.212: ~3.5 refused reads a second); its harnesses are the sandbox's (promptHarnesses).
	if s.pr.presetsAsked || !ok || s.ctx == nil || s.member != nil || time.Now().Before(s.pr.presetsAgain) {
		return
	}
	s.pr.presetsAsked = true
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		list, err := pr.ListPresets(ctx)
		s.update(func() {
			if err != nil {
				// Asked again in a while: a bridge not up yet is no answer, nor is a refusal a reason to ask every frame.
				s.pr.presetsAsked, s.pr.presetsAgain = false, time.Now().Add(presetsRetry)
				return
			}
			s.pr.presets = list
		})
	}()
}

// presetsRetry is how long a failed preset read waits before it is asked again.
const presetsRetry = 5 * time.Second

// promptHarness is the harness last taken, else Claude Code, else the first offered.
func (s *Store) promptHarness() string {
	hs := s.promptHarnesses()
	if slices.Contains(hs, s.pr.harness) {
		return s.pr.harness
	}
	if slices.Contains(hs, "Claude Code") {
		return "Claude Code"
	}
	return hs[0]
}

func (s *Store) offerOf(harness string) *source.LaunchOffer {
	for _, p := range s.pr.presets {
		if p.Name == harness {
			return launchOfferOf(p)
		}
	}
	if harness == "Claude Code" {
		o := claudeOffer
		return &o
	}
	return nil
}

// promptGateway is the live gateway's catalog, while it is online.
func (s *Store) promptGateway() *gatewayCatalog {
	if s.routing == nil || s.routing.state == nil {
		return nil
	}
	st := s.routing.state
	if st.Status != "online" || len(st.Models) == 0 {
		return nil
	}
	return &gatewayCatalog{IDs: routeChoices(st.Models), Models: st.Models, DefaultModel: sv(st.DefaultModel)}
}

func (s *Store) promptError(msg string) {
	s.pr.err, s.pr.errAt, s.pr.open = msg, time.Now(), true
}

// failedNow is the line a refused answer left, while it is fresh (wait-answer.ts · FAILED_MS):
// the box's note, the menu's foot and the bar's card all read it here, so none keeps it for good.
func (s *Store) failedNow() string {
	if s.pr.failed == "" || time.Since(s.pr.failAt) >= waitFailed {
		return ""
	}
	return s.pr.failed
}

// sayFailed leaves a line over the box for waitFailed.
func (s *Store) sayFailed(line string) {
	s.pr.failed, s.pr.failAt, s.pr.failedOf = line, time.Now(), ""
	s.wakeAfter(waitFailed)
}

func (s *Store) leaveToast(who, words string) {
	line := sentLine(words)
	if line == "" {
		return
	}
	s.pr.toast = &sentToast{who, line, time.Now()}
	s.wakeAfter(toastStay + 10*time.Millisecond)
}

func (s *Store) agentName(id string, rows []whoRow) string {
	for _, r := range rows {
		if r.ID == id {
			return r.Name
		}
	}
	return "the agent"
}
