package app

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// THE turn block and its pager (nodes/TurnView.tsx, TurnPager.tsx;
// styles.css · .vi-*): what an agent was asked, the tools it is using
// (newest last), where it is now, and what is typed unsent; under a card,
// ◀ CHECKPOINT i ▶, LIVE and FORK. History is fetched on the first page back
// and dropped on LIVE, so the next ◀ reads it again.

var toolGlyphs = []struct {
	re   *regexp.Regexp
	icon string
}{
	{regexp.MustCompile(`(?i)^Bash`), "bash"},
	{regexp.MustCompile(`(?i)^(Read|Write|Edit|Update|Create|NotebookEdit)`), "note"},
	{regexp.MustCompile(`(?i)^(Grep|Glob|Search|Find)`), "search"},
	{regexp.MustCompile(`(?i)^Web`), "browser"},
	{regexp.MustCompile(`(?i)^(Task|Agent)`), "agent"},
}

func toolGlyph(call string) string {
	for _, g := range toolGlyphs {
		if g.re.MatchString(call) {
			return g.icon
		}
	}
	return "dot"
}

// turnBlock draws TurnView.tsx for model, w wide (the roster row's look).
func turnBlock(c *ui.Context, k Ink, m TurnView, w float32) {
	line := func(text string, col ui.Color, weight int) {
		ui.Text(c, text).Font(k.mono()).FontSize(11).FontWeight(weight).TextColor(col).SingleLine().Width(w)
	}
	pending := func() {
		if m.PendingInput == nil || *m.PendingInput == "" {
			return
		}
		ui.Row(c).Width(w).Gap(4).Children(func() {
			ui.Text(c, "typing:").Font(k.mono()).FontSize(11).TextColor(k.Muted).NoWrap()
			ui.Text(c, *m.PendingInput+"▍").Font(k.mono()).FontSize(11).TextColor(k.Ink).SingleLine().Shrink(1)
		})
	}
	ui.Column(c).Width(w).Gap(2).Children(func() {
		if m.Ask == nil && m.Latest == nil && m.Title == nil && len(m.Tools) == 0 {
			if m.Tail == nil {
				line("Ready", k.Muted, 400)
			} else {
				line(*m.Tail, k.Ink, 400)
			}
			pending()
			return
		}
		if m.Title != nil && *m.Title != "" {
			line(*m.Title, k.Ink, 600)
		}
		if m.Ask != nil {
			ui.Row(c).Width(w).Gap(4).Children(func() {
				ui.Text(c, "You:").Font(k.mono()).FontSize(11).FontWeight(600).TextColor(k.SealText).NoWrap()
				ui.Text(c, *m.Ask).Font(k.mono()).FontSize(11).TextColor(k.InkSoft).SingleLine().Shrink(1)
			})
		}
		for i, call := range m.Tools {
			col := k.Muted
			if i == len(m.Tools)-1 {
				col = k.Ink
			}
			ui.Row(c).Width(w).Gap(4).AlignItems(ui.Center).Label(call).Children(func() {
				k.CrGlyph(c, toolGlyph(call), col, 11)
				ui.Text(c, call).Font(k.mono()).FontSize(11).TextColor(col).SingleLine().Shrink(1)
			})
		}
		if m.Latest != nil {
			col := k.Ink
			switch m.Latest.Tone {
			case "working":
				col = k.SealText
			case "waiting":
				col = k.Wait
			}
			ui.Row(c).Width(w).Gap(5).AlignItems(ui.Center).Children(func() {
				if m.Latest.Tone != "done" {
					ui.Box(c).Size(6, 6).Radius(k.R(3)).Background(col)
				}
				ui.Text(c, m.Latest.Text).Font(k.mono()).FontSize(11).TextColor(col).SingleLine().Shrink(1)
			})
		} else {
			line("Ready", k.Muted, 400)
		}
		pending()
	})
}

// turnPaging is useTurnPaging's lazy mode: a card's checkpoints, read on the first ◀.
type turnPaging struct {
	records  []source.TurnRecord
	cursor   *int
	fetching bool
	forking  bool
	count    int // the live turn count, for the label while no records are held
}

func (s *Store) pagingOf(id string, turnCount int) *turnPaging {
	if s.cards.pages == nil {
		s.cards.pages = map[string]*turnPaging{}
	}
	p := s.cards.pages[id]
	if p == nil {
		p = &turnPaging{}
		s.cards.pages[id] = p
	}
	if p.count != turnCount && p.cursor != nil {
		s.readTurns(id, p, false) // another turn completed while paging: refresh
	}
	p.count = turnCount
	return p
}

func (p *turnPaging) viewing() *source.TurnRecord {
	if p.cursor == nil || p.records == nil || *p.cursor >= len(p.records) {
		return nil
	}
	return &p.records[*p.cursor]
}

func (p *turnPaging) total() int {
	if p.records != nil {
		return len(p.records)
	}
	return p.count
}

func (s *Store) readTurns(id string, p *turnPaging, first bool) {
	src, ok := s.src.(source.Turns)
	if !ok || p.fetching {
		return
	}
	p.fetching = true
	cardCall(s, func(ctx context.Context) ([]source.TurnRecord, error) { return src.ListTurns(ctx, id) }, func(list []source.TurnRecord, err error) {
		p.fetching = false
		if err != nil || len(list) == 0 && first {
			return
		}
		p.records = list
		if first {
			at := len(list) - 1 // the first ◀ from live lands on the latest completed turn
			p.cursor = &at
		}
	})
}

func (s *Store) pageBack(id string, p *turnPaging) {
	if p.records == nil {
		s.readTurns(id, p, true)
		return
	}
	at := len(p.records)
	if p.cursor != nil {
		at = *p.cursor
	}
	at = max(0, at-1)
	p.cursor = &at
}

func (p *turnPaging) forward() {
	if p.records == nil || p.cursor == nil {
		return
	}
	if *p.cursor+1 >= len(p.records) {
		p.live()
		return
	}
	at := *p.cursor + 1
	p.cursor = &at
}

// live drops the cache, so the next ◀ reads the history again.
func (p *turnPaging) live() { p.cursor, p.records = nil, nil }

func (s *Store) forkFrom(id string, p *turnPaging) {
	src, ok := s.src.(source.Turns)
	if !ok || p.forking {
		return
	}
	var index *int
	if v := p.viewing(); v != nil {
		index = &v.Index
	}
	p.forking = true
	cardCall(s, func(ctx context.Context) (struct{}, error) { return struct{}{}, src.ForkTerminal(ctx, id, index) }, func(_ struct{}, err error) {
		p.forking = false
		if err != nil {
			s.Err = "Fork failed: " + err.Error()
		}
	})
}

// turnPagerBar is TurnPagerBar: ◀ CHECKPOINT i ▶ · LIVE · FORK.
func (s *Store) turnPagerBar(c *ui.Context, k Ink, id string, p *turnPaging, forkable bool) {
	v := p.viewing()
	count := p.total()
	atOldest := p.cursor != nil && *p.cursor+1 <= 1
	btn := func(key, title string, disabled bool, do func(), body func()) {
		b := ui.Row(c).Height(20).Padding(0, 5).Gap(3).AlignItems(ui.Center).Radius(k.R(3)).InsetShadow(0, 0, 0, 1, k.Hair2).Key(key).Label(title).Children(body)
		if disabled {
			b.Opacity(0.4)
		} else {
			b.OnClick(do)
		}
	}
	ui.Row(c).Height(26).Gap(6).AlignItems(ui.Center).Padding(0, 6).Children(func() {
		btn("pager-prev-"+id, "Previous checkpoint", count == 0 || atOldest, func() { s.pageBack(id, p) }, func() { k.CrGlyph(c, "prev", k.Ink, 10) })
		label := fmt.Sprintf("LIVE · %d CHECKPOINT", count)
		if count != 1 {
			label += "S"
		}
		if v != nil {
			label = "CHECKPOINT " + strconv.Itoa(v.Index)
		}
		ui.Text(c, label).Font(k.mono()).FontSize(9).LetterSpacing(k.track(0.7)).TextColor(k.InkSoft).NoWrap()
		btn("pager-next-"+id, "Next checkpoint", v == nil, p.forward, func() { k.CrGlyph(c, "next", k.Ink, 10) })
		if v != nil {
			btn("pager-live-"+id, "Back to live view", false, p.live, func() {
				ui.Text(c, k.caps("LIVE")).Font(k.mono()).FontSize(9).LetterSpacing(k.track(0.7)).TextColor(k.Ink)
			})
		}
		if forkable {
			title := "Fork a new agent from the latest checkpoint"
			if v != nil {
				title = "Fork a new agent from checkpoint " + strconv.Itoa(v.Index)
			}
			btn("pager-fork-"+id, title, count == 0 || p.forking, func() { s.forkFrom(id, p) }, func() {
				k.CrGlyph(c, "fork", k.Ink, 10)
				word := "FORK"
				if p.forking {
					word = "…"
				}
				ui.Text(c, word).Font(k.mono()).FontSize(9).LetterSpacing(k.track(0.7)).TextColor(k.Ink)
			})
		}
	})
}

// pastTurnView is PastTurnView: the prompt and the recorded reply of a checkpoint.
func pastTurnView(c *ui.Context, k Ink, r source.TurnRecord, w float32) {
	ui.Column(c).Width(w).Gap(4).Children(func() {
		ui.Row(c).Width(w).Gap(4).Children(func() {
			p := r.Prompt
			lead := "You:"
			if isHarnessNotice(&p) {
				lead, p = "Task:", noticeLine(p)
			} else if p == "" {
				p = "(empty prompt)"
			}
			ui.Text(c, lead).Font(k.mono()).FontSize(11).FontWeight(600).TextColor(k.SealText).NoWrap()
			ui.Text(c, p).Font(k.mono()).FontSize(11).TextColor(k.InkSoft).Wrap().MaxLines(3).Shrink(1)
		})
		reply := r.Reply
		if reply == "" {
			reply = "(no visible output this turn)"
		}
		ui.Text(c, reply).Font(k.mono()).FontSize(11).LineHeight(1.39).TextColor(k.Ink).Wrap().MaxLines(6).Width(w)
		meta := "checkpoint " + strconv.Itoa(r.Index)
		if r.Title != "" {
			meta += " · " + r.Title
		}
		meta += " · " + timeLabel(r.EndedAt) + " · " + durationLabel(r.EndedAt-r.StartedAt)
		ui.Text(c, meta).Font(k.mono()).FontSize(9.5).TextColor(k.Muted).SingleLine().Width(w)
	})
}

// timeLabel is toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) in en-US.
func timeLabel(ms float64) string {
	t := time.UnixMilli(int64(ms)).In(time.Local)
	h := t.Hour() % 12
	if h == 0 {
		h = 12
	}
	ampm := "AM"
	if t.Hour() >= 12 {
		ampm = "PM"
	}
	return fmt.Sprintf("%02d:%02d %s", h, t.Minute(), ampm)
}

// durationLabel is TurnPager.tsx · durationLabel.
func durationLabel(ms float64) string {
	secs := int(math.Max(1, jsRound(ms/1000)))
	if secs >= 60 {
		return fmt.Sprintf("%dm%02ds", secs/60, secs%60)
	}
	return strconv.Itoa(secs) + "s"
}
