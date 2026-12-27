package app

import (
	"context"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A LONG PROMPT OF THE FEED IS READ WHOLE WHEN SOMEBODY WANTS IT. A bubble shows six lines, and a
// feed's page brings as much of a prompt as they can hold (source.FeedPromptMax) with the whole
// one's length and hash. What this app already has of it (the page before, a handover, a prompt it
// heard) takes its place at once, by that hash, so whatever compares a prompt's words has them all.
// The rest is asked for when the bubble is opened, held or forwarded, and until it is here the bubble
// says so: no quote, no copy and no forwarded message is ever made of a cut one.

// promptRead is one ask for a whole prompt: under way, or failed.
type promptRead struct {
	busy, failed bool
	then         []func(words string)
}

// promptsKnown is what the feed's cut prompts were last looked up in.
type promptsKnown struct {
	read         uint64
	takes, heard int
	take         float64
}

// slipKnown puts the whole prompts this app holds into h, where its page has them cut. before is
// the page h held until now.
func (s *Store) slipKnown(id string, h *slipHist, before []source.TurnRecord) {
	at := promptsKnown{read: h.landed, takes: len(s.loose.taken)}
	if at.takes > 0 {
		at.take = s.loose.taken[at.takes-1].At
	}
	heard := s.slips.heard[id]
	if heard != nil {
		at.heard = len(heard.prompts)
	}
	if h.known == at || !slices.ContainsFunc(h.records, promptIsCut) {
		return
	}
	h.known = at
	var words []string
	for _, r := range before {
		if r.PromptCut == nil {
			words = append(words, r.Prompt)
		}
	}
	for _, t := range s.loose.taken {
		if t.TerminalID == id {
			words = append(words, takeSaid(t))
		}
	}
	if heard != nil {
		for _, p := range heard.prompts {
			words = append(words, p.text)
		}
	}
	for _, w := range words {
		h.putPrompt(w)
	}
}

func promptIsCut(r source.TurnRecord) bool { return r.PromptCut != nil }

// putPrompt makes the cut prompts that words are whole.
func (h *slipHist) putPrompt(words string) {
	for i, r := range h.records {
		if r.PromptCut != nil && r.PromptIs(words) {
			r.Prompt, r.PromptCut = words, nil
			h.records = slices.Clone(h.records)
			h.records[i] = r
		}
	}
}

// promptReadOf is p's ask, nil when nothing was asked.
func (s *Store) promptReadOf(id string, p roundPrompt) *promptRead {
	if h := s.slips.hist[id]; h != nil && p.cut != nil {
		return h.reads[p.cut.Hash]
	}
	return nil
}

// wholePrompt gives then the whole words of p, agent id's: now, or when they were read. A read that
// failed is asked again here.
func (s *Store) wholePrompt(id string, p roundPrompt, then func(words string)) {
	if p.cut == nil {
		then(p.text)
		return
	}
	h := s.slips.hist[id]
	src, ok := s.src.(source.TurnTailValidator)
	if h == nil || !ok || s.ctx == nil {
		return
	}
	hash := p.cut.Hash
	if h.reads == nil {
		h.reads = map[string]*promptRead{}
	}
	read := h.reads[hash]
	if read == nil {
		read = &promptRead{}
		h.reads[hash] = read
	}
	read.then = append(read.then, then)
	if read.busy {
		return
	}
	read.busy, read.failed = true, false
	cut := source.TurnRecord{Prompt: p.raw, PromptCut: p.cut}
	cardCall(s, func(ctx context.Context) (source.TurnRecord, error) { return src.WholeTurn(ctx, id, p.turn) },
		func(whole source.TurnRecord, err error) {
			read.busy = false
			waiting := read.then
			read.then = nil
			if err != nil || !cut.PromptIs(whole.Prompt) {
				read.failed = true
				return
			}
			delete(h.reads, hash)
			h.putPrompt(whole.Prompt)
			_, words := splitSender(strings.TrimSpace(whole.Prompt))
			for _, then := range waiting {
				then(strings.TrimSpace(words))
			}
		})
}

// saidPrompt is p as a message to hold or forward, its rest read when it has one.
func (s *Store) saidPrompt(id, who, key string, p roundPrompt) saidWords {
	m := saidWords{agent: id, who: who, key: key, all: p.text}
	if p.cut == nil {
		return m
	}
	is := func(what func(*promptRead) bool) func() bool {
		return func() bool { r := s.promptReadOf(id, p); return r != nil && what(r) }
	}
	m.rest = &saidRest{
		read:   func(then func(string)) { s.wholePrompt(id, p, then) },
		busy:   is(func(r *promptRead) bool { return r.busy }),
		failed: is(func(r *promptRead) bool { return r.failed }),
	}
	return m
}

// promptRest is the foot of an opened prompt whose rest is not here yet: it asks for it once, says
// it is on its way, or that it could not be read, with a press to ask again.
func (s *Store) promptRest(c *ui.Context, k Ink, id string, p roundPrompt, key chatBubbleKey) {
	read := s.promptReadOf(id, p)
	words := "Reading the rest…"
	if read != nil && read.failed {
		words = "The rest could not be read. Press to read it again."
	}
	t := ui.Text(c.Key(chatBubbleKeyed("rest", key)), words).Font(Mono).FontSize(11).Italic().TextColor(k.InkSoft).Wrap()
	ask := func() { s.wholePrompt(id, p, func(string) {}) }
	if read == nil {
		ask()
	} else if read.failed {
		tapFeel(t.OnClick(ask), k.Ink, k.R(6))
	}
}

// promptKeyMax is how much of a prompt names its bubble: less than a cut one always holds, so a
// bubble that was opened stays open when its whole words come.
const promptKeyMax = 1000

func promptKeyWords(text string) string {
	if len(text) <= promptKeyMax {
		return text
	}
	n := promptKeyMax
	for n > 0 && !utf8.RuneStart(text[n]) {
		n--
	}
	return text[:n]
}
