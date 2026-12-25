package app

import (
	"regexp"
	"slices"
	"strings"
	"time"
)

// THE DRAFT IS THE AGENT'S OWN INPUT LINE (prompt/live-line.ts; owner,
// 2026-11-01: the prompt box "同步 LIVE"). The box's draft for the agent it
// carries is typed into that agent's terminal as it is written, so LIVE shows
// the same words in the agent's own input box, and a send is only what is
// left plus Enter. Words typed in LIVE come back the other way: the tracker
// reads what sits unsent in the box (Activity.PendingInput) and the draft
// takes it.
//
// Owner, 2026-12-04: the native box sent the whole draft in one burst with
// its Enter behind it. A TUI busy redrawing (LIVE's resize makes Claude
// repaint its whole conversation) reads the two together as one paste, and
// the Enter stays in the line: the words sat in LIVE, unsent, and CHAT and
// LOG never saw them. Typed as they are written, the words reach the line
// long before the Enter does.
//
// Held back while the agent asks a question (a letter typed into a menu is an
// answer), past lineMax, and for a card that cannot start: the words wait in
// the draft and go whole with the send.

const (
	lineBackspace = "\x7f"
	// lineMax is the longest draft kept on the agent's line, in bytes (live-line.ts · LINE_MAX):
	// Claude folds a longer paste into one [Pasted text] token a single Backspace takes.
	lineMax = 500
	// lineQuiet is how long after a keystroke here the tracker's reading lags behind ours (QUIET_MS).
	lineQuiet = 1200 * time.Millisecond
	// lineOwnMax, lineOwnFor: how many of this box's own edits wait to be read back, and how long
	// after the last one they are still expected.
	lineOwnMax = 256
	lineOwnFor = 30 * time.Second
	// lineSpareBackspaces: the tracker's reading is trimmed, so what it left off the end is still there.
	lineSpareBackspaces = 16
	// codexKillLines: Codex's lines, cleared before a send rebuilds its box (CODEX_CLEAR).
	codexKillLines = 8
	pasteOpen      = "\x1b[200~"
	pasteClose     = "\x1b[201~"
)

// codexClear empties Codex's box: before the cursor, all after it (two Ctrl-K a line), then each line above.
var codexClear = "\x15" + strings.Repeat("\x0b", 2*codexKillLines) + strings.Repeat("\x7f\x15", codexKillLines)

// lineRebuiltOnSend: harnesses whose line a send clears and types whole (shared/harness-ui.ts).
var lineRebuiltOnSend = map[string]bool{"codex": true}

// liveLine is what this app believes it typed into an agent's input line, and the tracker's last reading of it.
// sent is what the last send emptied it of, until the tracker reads the line empty or holding other words.
type liveLine struct {
	typed, seen, sent string
	editedAt          time.Time
	// own is what the line held after each edit made here, oldest first, not yet read back.
	own []string
	// whole: the words came back unsent, with a line break under them or without; an edit types the line anew.
	whole bool
}

// withOwn is the line with one more edit made here waiting to be read back.
func (l liveLine) withOwn(text string) liveLine {
	own := append(slices.Clone(l.own), jsTrim(text))
	l.own = own[max(0, len(own)-lineOwnMax):]
	return l
}

// readOwn: a reading that is an edit made here, however late it comes, is not words typed in LIVE.
// Readings come in the order the edits were made, so the ones up to it are done with.
func (l liveLine) readOwn(pending string) (liveLine, bool) {
	if time.Since(l.editedAt) > lineOwnFor {
		l.own = nil
		return l, false
	}
	at := slices.Index(l.own, pending)
	if at >= 0 {
		l.own = l.own[at+1:]
	}
	return l, at >= 0
}

func overLine(text string) bool { return len(text) > lineMax }

// keysFor turns one input line into another: back over what differs, type the rest.
func keysFor(from, to string) string {
	was, next := []rune(from), []rune(to)
	same := 0
	for same < len(was) && same < len(next) && was[same] == next[same] {
		same++
	}
	return strings.Repeat(lineBackspace, len(was)-same) + string(next[same:])
}

// lineKeys is keysFor for a line that may be folded: only one that came from LIVE gets this long,
// so any edit but words after it clears it and types it all again.
func lineKeys(from, to string) string {
	if !overLine(from) || strings.HasPrefix(to, from) {
		return keysFor(from, to)
	}
	return strings.Repeat(lineBackspace, len([]rune(from))+lineSpareBackspaces) + to
}

func pasted(text string) string { return pasteOpen + text + pasteClose }

// rebuildKeys makes Codex's box hold exactly text: the words as one paste, each picture as its own.
func rebuildKeys(text string) string {
	words := jsTrim(shownWords(text))
	var b strings.Builder
	b.WriteString(codexClear)
	if words != "" {
		b.WriteString(pasted(words))
	}
	for i, token := range pictureTokens(text) {
		if words != "" || i > 0 {
			b.WriteString(" ")
		}
		b.WriteString(pasted(token))
	}
	return b.String()
}

// namingAgent is a draft that is only "@" and the start of a name.
var namingAgent = regexp.MustCompile(`^\s*@(\S*)$`)

// lineTextFor is what the agent's line should hold for this draft. "@Other …" is for Other, so none
// of it; nor an "@" still on its way to naming an agent. "@Self …" is just the words. A whole
// "#Name", or a teammate's "@Name", goes in as the command that reaches it; one still being typed
// waits for its name.
func lineTextFor(text, targetID string, mention *promptMention, rows []whoRow, arts []promptArtifact) string {
	body := text
	if mention != nil {
		if mention.ID != targetID {
			return ""
		}
		body = mention.Text
	} else if m := namingAgent.FindStringSubmatch(shownWords(text)); m != nil {
		q := jsLower(m[1])
		if slices.ContainsFunc(rows, func(r whoRow) bool { return strings.HasPrefix(jsLower(r.Name), q) }) {
			return ""
		}
	}
	words := shownWords(body)
	teammates := slices.DeleteFunc(slices.Clone(rows), func(r whoRow) bool { return r.ID == targetID })
	ats := make([]string, len(teammates))
	for i, r := range teammates {
		ats[i] = r.Name
	}
	hashes := make([]string, len(arts))
	for i, a := range arts {
		hashes[i] = a.Name
	}
	if at := lineNameOnItsWay(words, ats, hashes); at >= 0 {
		body = withShownWords(body, u16Of(words).slice(0, at))
	}
	refs := append(artifactRefs(body, arts), agentRefs(body, rows, targetID)...)
	return expandRefs(body, refs)
}

// lineNameOnItsWay is where the "@…" or "#…" at the words' end starts while a name could still
// become it and none is it yet, else -1 (artifact-refs.ts · pendingName). UTF-16 offsets.
func lineNameOnItsWay(text string, ats, hashes []string) int {
	u := u16Of(text)
	for i := len(u) - 1; i >= 0; i-- {
		if u[i] != '@' && u[i] != '#' {
			continue
		}
		if i > 0 && !isJSSpace(rune(u[i-1])) {
			continue
		}
		q := jsLower(u.slice(i+1, len(u)))
		names := ats
		if u[i] == '#' {
			names = hashes
		}
		if slices.ContainsFunc(names, func(n string) bool { return jsLower(n) == q }) {
			return -1
		}
		could := slices.ContainsFunc(names, func(n string) bool {
			n = jsLower(n)
			return strings.HasPrefix(n, q) || (q != "" && !strings.ContainsFunc(q, isJSSpace) && strings.Contains(n, q))
		})
		if could {
			return i
		}
	}
	return -1
}

// lineOf is the agent's line as this app knows it; first met, as the tracker reads it.
func (s *Store) lineOf(id string) liveLine {
	if l, ok := s.lines[id]; ok {
		return l
	}
	pending := ""
	if a, ok := s.Activity[id]; ok && a.PendingInput != nil {
		pending = *a.PendingInput
	}
	l := liveLine{typed: pending, seen: pending}
	s.setLine(id, l)
	return l
}

func (s *Store) setLine(id string, l liveLine) {
	if s.lines == nil {
		s.lines = map[string]liveLine{}
	}
	s.lines[id] = l
}

// lineWaits: the agent asks a question, so a letter typed into its line would be an answer.
func (s *Store) lineWaits(id string) bool {
	a, ok := s.Activity[id]
	return ok && a.Phase == "waiting"
}

// lineHeld: a card that cannot start has nothing behind its line (crew-rows.ts · holdLines).
func (s *Store) lineHeld(id string) bool { return s.m17.failure[id] != nil }

// lineRebuilt: the agent's harness clears its box and takes the draft whole on a send.
func (s *Store) lineRebuilt(id string) bool {
	for _, r := range s.promptRows() {
		if r.ID == id {
			return lineRebuiltOnSend[r.Preset]
		}
	}
	return false
}

// typeLine brings the agent's input line to text: its words only, unless force (a send), which
// types its picture paths too, last. Withheld while it asks, past lineMax or held, unless force.
func (s *Store) typeLine(id, text string, force bool) {
	line, now := s.lineOf(id), time.Now()
	want := text
	if !force {
		want = shownWords(text)
		if s.lineHeld(id) || overLine(want) || s.lineWaits(id) {
			line.editedAt = now
			s.setLine(id, line)
			return
		}
	}
	keys := lineKeys(line.typed, want)
	if line.whole && keys != "" {
		keys = strings.Repeat(lineBackspace, len([]rune(line.typed))+lineSpareBackspaces) + want
		line.whole = false
	}
	line.typed, line.editedAt = want, now
	if keys != "" {
		line = line.withOwn(want)
	}
	s.setLine(id, line)
	if keys != "" {
		s.typeKeys(id, keys)
	}
}

// submitLine is Enter on the agent's line holding text (empty: whatever is there); done hears how
// the Enter went. The line is empty afterwards.
func (s *Store) submitLine(id, text string, done func(error)) {
	switch {
	case text != "" && s.lineRebuilt(id):
		s.typeKeys(id, rebuildKeys(text))
	case text != "":
		s.typeLine(id, text, true)
	}
	s.typeKeysThen(id, "\r", done)
	if text == "" {
		text = s.lineOf(id).typed
	}
	s.endLine(id, text)
}

// endLine: the line was submitted with sent on it, so it holds nothing now.
func (s *Store) endLine(id, sent string) {
	line := s.lineOf(id)
	line.typed, line.seen, line.sent, line.editedAt, line.whole = "", "", jsTrim(sent), time.Now(), false
	s.setLine(id, line.withOwn(""))
}

// unsentLine: an Enter that never went leaves the line as last read, so the next send types the words again.
func (s *Store) unsentLine(id string) {
	line := s.lineOf(id)
	line.typed, line.sent = line.seen, ""
	if n := len(line.own); n > 0 && line.own[n-1] == "" {
		line.own = line.own[:n-1] // the empty line the Enter would have left
	}
	s.setLine(id, line)
}

// lateSent: a reading of the line that is only (the start of) what was just sent is this app's own
// keys read before their Enter, however late it arrives (owner 12-19 L360: on a phone it came
// after the quiet window and the sent words went back into the box).
func lateSent(known liveLine, pending string) bool {
	// A picture's path on the line came with the send (the words, then the words and the path).
	words := jsTrim(shownWords(pending))
	// A reply's quote goes ahead of the words only with the send: the words alone were on the line before it.
	return known.sent != "" && words != "" &&
		(strings.HasPrefix(known.sent, words) || strings.HasPrefix(saidQuote.ReplaceAllString(known.sent, ""), words))
}

// observeLine takes the tracker's reading of the agent's line: words typed there (in LIVE, on
// another device) become the draft, unless they are only this app's own keys, late.
func (s *Store) observeLine(id string, d *string) {
	a, ok := s.Activity[id]
	if !ok || a.Mirrorless {
		return
	}
	pending := ""
	if a.PendingInput != nil {
		pending = *a.PendingInput
	}
	// Words this box sent and the agent never took: they stand on its line, and come back to be sent again.
	// A message already begun goes after them, or its send would land behind words nobody sees; one for
	// another agent ("@Other …") is left alone, and they come back once it has gone.
	if a.Unsent && pending != "" && s.lines[id].seen != pending {
		if strings.HasPrefix(jsTrim(*d), "@") {
			line := s.lineOf(id)
			line.typed, line.whole = pending, true
			s.setLine(id, line)
			return
		}
		s.setLine(id, liveLine{typed: pending, seen: pending, whole: true})
		if *d == "" {
			*d = pending
		} else {
			*d = pending + "\n" + *d
		}
		return
	}
	known, ok := s.lines[id]
	if !ok {
		s.setLine(id, liveLine{typed: pending, seen: pending})
		if pending != "" && *d == "" {
			*d = pending
		}
		return
	}
	if pending == known.seen {
		return
	}
	read, own := known.readOwn(pending)
	read.seen = pending
	if !lateSent(known, pending) {
		read.sent = "" // the Enter was read, or words were typed after it
	}
	if own || time.Since(known.editedAt) < lineQuiet || pending == jsTrim(known.typed) || lateSent(known, pending) {
		s.setLine(id, read)
		return
	}
	read.typed = pending
	s.setLine(id, read)
	// A draft waiting in the box is not on the line: the line has no say over it.
	words := shownWords(*d)
	if overLine(words) && jsTrim(words) != jsTrim(known.typed) {
		return
	}
	// The line has the words; the draft's pictures were never on it, so they stay, unless the
	// line was emptied there (Enter or a clear in LIVE): they go with the words.
	var pictures []string
	if pending != "" {
		for _, t := range pictureTokens(*d) {
			if !strings.Contains(pending, t) {
				pictures = append(pictures, t)
			}
		}
	}
	*d = draftOf(pending, pictures)
}

// followLine keeps the agent the box carries and its draft in step, once a frame: LIVE's words
// into the draft, the draft's edits onto the line, and words held while it asked once it is done.
func (s *Store) followLine(to string, d *string, rows []whoRow) {
	p := &s.pr
	if to == "" {
		p.lineTo = ""
		return
	}
	before := *d
	// A reading waits while an input method composes in the box (new words under it would drop the
	// preedit), and behind an edit made this very frame, which is the newer of the two.
	if edited := to == p.lineTo && *d != p.lineDraft; !edited && !p.composing {
		s.observeLine(to, d)
	}
	if *d != before {
		p.shown = shownWords(*d)
		p.lastShown = p.shown
	}
	waits := s.lineWaits(to)
	if to == p.lineTo && (*d != p.lineDraft || (p.lineWaited && !waits)) {
		s.typeLine(to, lineTextFor(*d, to, mentionTarget(*d, rows), rows, s.promptArtifacts()), false)
	}
	p.lineTo, p.lineDraft, p.lineWaited = to, *d, waits
}
