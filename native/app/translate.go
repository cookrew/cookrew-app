package app

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A checkpoint, translated (TranslateButton.tsx, use-checkpoint-translation.ts,
// TerminalOverlay.tsx · popout-translation): one button and a language menu
// in ⋯; the body cut into pieces a small model can finish, asked one after
// another so the count moves and STOP stops; a strip that says whose words
// are on screen. A view, never a write: the record keeps what was said.

// fullDeep is the full view's deep state: what the store holds for M08's parts.
type fullDeep struct {
	// clip is the paste key's note under the head (p2_clip_note.go).
	clip p2Clip
	// dropHeld shows the drop hint as a file drag held over the body would (p2_drop_hint.go).
	dropHeld bool
	tr       *translation
	pictures pictureCache
	arts     artsState
	watch    watches
	subPick  *subPick
	watchOn  bool
	// phone is this frame's stage a phone's (full_phone.go · fullGeoFor), set before the sheet is drawn.
	phone bool
	// watchWord is this frame's state word that toggles the panel: a press on it is not "outside".
	watchWord   ui.Element
	watchWordOK bool
	tagSince    int64
	tagFocus    int // the focused checkpoint's index + 1; 0 is none (T0 is index 0)
	// marqueeAt, when set, is the marquee's clock in seconds (a test's frozen frame).
	marqueeAt func() float64
}

type checkpointTranslation struct {
	index         int
	prompt, reply *string
}

type translation struct {
	agent    string
	run      atomic.Int64
	showing  *checkpointTranslation
	language string
	working  bool
	done     int
	total    int
	err      string
	host     *string
	hostRead bool
	menu     bool
}

// trOf is the translation state of agent id (a new agent starts with none).
func (s *Store) trOf(id string) *translation {
	t := s.deep.tr
	if t == nil || t.agent != id {
		if t != nil {
			t.run.Add(1)
		}
		t = &translation{agent: id}
		s.deep.tr = t
		s.readTranslateHost(t)
	}
	return t
}

func (s *Store) readTranslateHost(t *translation) {
	tr, ok := s.src.(source.Translator)
	if !ok || t.hostRead {
		return
	}
	t.hostRead = true
	go func() {
		raw, err := tr.TranslateHost(s.ctx)
		var host *string
		if err == nil {
			json.Unmarshal(raw, &host)
		}
		s.update(func() { t.host = host })
	}()
}

// translatedFor is what a checkpoint shows translated, when it is the one translated.
func (s *Store) translatedFor(agent string, ordinal int) (*string, *string, bool) {
	t := s.deep.tr
	if t == nil || t.agent != agent || t.showing == nil || t.showing.index != ordinal {
		return nil, nil, false
	}
	return t.showing.prompt, t.showing.reply, true
}

func (t *translation) clear() {
	t.run.Add(1)
	t.showing, t.language, t.working, t.done, t.total, t.err = nil, "", false, 0, 0, ""
}

func (t *translation) note(msg string) {
	t.clear()
	t.err = msg
}

// pickTranslation translates the checkpoint in view, or the newest (TerminalOverlay.tsx · pickTranslation).
func (s *Store) pickTranslation(agent, code string) {
	t := s.trOf(agent)
	m := s.chat
	if m == nil || m.id != agent {
		t.note("This card has no checkpoint to translate yet.")
		return
	}
	target, has := m.active, m.hasActive
	if !has && len(m.index) > 0 {
		target, has = m.index[len(m.index)-1].Ordinal, true
	}
	if !has && len(m.blocks) > 0 {
		target, has = m.blocks[len(m.blocks)-1].Ordinal, true
	}
	if !has {
		t.note("This card has no checkpoint to translate yet.")
		return
	}
	b := m.loadedAt(target)
	if b == nil || b.cut {
		t.note(fmt.Sprintf("Checkpoint T%d is not loaded yet — scroll to it and try again.", target))
		return
	}
	s.translate(t, target, b.Prompt, b.Reply, code)
}

type translatePiece struct {
	text  string
	reply bool
}

func (s *Store) translate(t *translation, index int, prompt, reply, language string) {
	run := t.run.Add(1)
	limit := translateChunkChars
	if t.host != nil {
		limit = remoteChunkChars
	}
	var work []translatePiece
	for _, p := range splitForTranslation(prompt, limit) {
		work = append(work, translatePiece{p, false})
	}
	for _, p := range splitForTranslation(reply, limit) {
		work = append(work, translatePiece{p, true})
	}
	total := len(work)
	t.showing, t.language, t.err = nil, language, ""
	if total == 0 {
		t.language = ""
		t.err = "There is nothing to translate in this checkpoint."
		return
	}
	t.working, t.done, t.total = true, 0, total
	tr, ok := s.src.(source.Translator)
	if !ok {
		t.working = false
		t.err = translateFailureText["request-failed"] + " (this source has no translator)"
		return
	}
	go func() {
		var outP, outR []string
		done, echoed := 0, 0
		partial := func(any bool) *checkpointTranslation {
			if !any {
				return nil
			}
			c := &checkpointTranslation{index: index}
			if len(outP) > 0 {
				p := strings.Join(outP, "")
				c.prompt = &p
			}
			if len(outR) > 0 {
				r := strings.Join(outR, "")
				c.reply = &r
			}
			return c
		}
		put := func(text string, toReply bool) {
			if toReply {
				outR = append(outR, text)
			} else {
				outP = append(outP, text)
			}
		}
		for _, piece := range work {
			if t.run.Load() != run {
				return
			}
			failure, detail := "", ""
			raw, err := tr.Translate(s.ctx, piece.text, language)
			if t.run.Load() != run {
				return
			}
			var res struct {
				OK      bool   `json:"ok"`
				Text    string `json:"text"`
				Failure string `json:"failure"`
			}
			switch {
			case err != nil:
				failure, detail = "request-failed", strings.TrimSpace(err.Error())
			case json.Unmarshal(raw, &res) != nil:
				failure = "unusable-output"
			case !res.OK:
				failure = res.Failure
			case looksUntranslated(piece.text, res.Text, language):
				failure = "unusable-output"
			default:
				put(res.Text, piece.reply)
			}
			reason := translateFailureText[failure]
			if detail != "" {
				reason += " (" + detail + ")"
			}
			switch {
			case failure == "unusable-output":
				put(piece.text, piece.reply)
				echoed++
				done++
				show, d := partial(true), done
				s.update(func() {
					if t.run.Load() == run {
						t.showing, t.working, t.done, t.err = show, d < total, d, ""
					}
				})
				continue
			case failure != "":
				show, d := partial(done > 0), done
				msg := reason
				if d > 0 {
					msg = fmt.Sprintf("Stopped after %d of %d pieces — %s The rest is unchanged.", d, total, reason)
				}
				s.update(func() {
					if t.run.Load() == run {
						t.showing, t.working, t.done, t.err = show, false, d, msg
					}
				})
				return
			}
			done++
			show, d := partial(true), done
			msg := ""
			if d >= total && echoed > 0 {
				piece, verb := "pieces", "are"
				if echoed == 1 {
					piece, verb = "piece", "is"
				}
				msg = fmt.Sprintf("%d of %d %s came back untranslated and %s shown as written.", echoed, total, piece, verb)
			}
			s.update(func() {
				if t.run.Load() == run {
					t.showing, t.working, t.done, t.err = show, d < total, d, msg
				}
			})
		}
	}()
}

// translateStripH is the strip with its words on one line.
const translateStripH = 31 // styles.css · .popout-translation: 5 + the 20 button + 5, and its 1.5 rule (one row at ×1)

// translationStrip says which words these are (popout-translation): drawn when draw, its height either way.
func (s *Store) translationStrip(c *ui.Context, k Ink, agent string, w float32, draw bool) float32 {
	t := s.deep.tr
	if t == nil || t.agent != agent || !(t.working || t.err != "" || t.showing != nil) {
		return 0
	}
	// transcript-paper.css · .lod-overlay: inside the zoomed terminal the phosphor tokens are the
	// paper's own (--phos-bg the card, --phos the ink, --phos-dim the muted), whatever the skin.
	// A failed one is --amber-soft on that card, as the renderer has it (barely legible; reported).
	phos, dim, bg := k.Ink, k.Muted, k.Card
	fg := phos
	if t.err != "" {
		fg = k.GoldSoft
		if k.sorbet != nil {
			fg = k.Ink // its GoldSoft is a paper, not a color to write in
		}
	}
	var say string
	switch {
	case t.working:
		say = "Translating into " + languageName(t.language)
		if t.host != nil {
			say += " via " + *t.host
		} else {
			say += " on this machine"
		}
		if t.total > 1 {
			say += fmt.Sprintf(" — %d of %d", t.done, t.total)
		}
		say += "…"
	case t.err != "":
		say = t.err
	default:
		say = "Showing " + languageName(t.language) + " — a translation of this checkpoint, not the words on disk."
		if t.host != nil {
			say += " Translated by " + *t.host + "."
		}
	}
	// What it has to say is read whole: past one line the strip grows (a failure's reason stopped at "so nothin…").
	word := ""
	switch {
	case t.working:
		word = "STOP"
	case t.showing != nil:
		word = "SHOW ORIGINAL"
	case t.err != "":
		word = "DISMISS"
	}
	tall := float32(translateStripH)
	room := w - 24 - 1.5
	if word != "" {
		room -= wordsWidth(c, word, Mono, 8.5, 400) + 0.68*float32(len(word)) + 18 + 10
	}
	spaced := func(width float32) float32 { // the words' own .4 between letters, which measuring leaves out
		_, h := c.MeasureText(max(60, width), ui.Span{Text: say, Font: Mono, Size: 10.7})
		return h
	}
	if wordsWidth(c, say, Mono, 10.7, 400) > room {
		tall = max(tall, min(spaced(room), 5*15)+14)
	}
	if !draw {
		return tall
	}
	button := func(word string) {
		// .cr-btn.sm, as the full view's other buttons (p2OpenTerminal).
		tapFeel(ui.Box(c).Height(20).Padding(0, 8).Background(k.Card).Border(1, k.Rule).Radius(k.R(5)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, word).Font(Mono).FontSize(8.5).LetterSpacing(0.68).TextColor(k.Ink).Translate(0, -1) // MyGo's mono sits a pixel low
		}).Key("tr-"+strings.ToLower(word)).Label(word).OnClick(t.clear), k.Ink, k.R(5))
	}
	ui.Row(c).Absolute().Left(0).Top(0).Size(w, tall).Padding(5, 12).Gap(10).AlignItems(ui.Center).Background(bg).
		BorderWidth(0, 0, 1, 0).BorderColor(dim).Key("translation").Children(func() {
		ui.Text(c, say).Font(Mono).FontSize(10).LetterSpacing(0.4).TextColor(fg).MaxLines(5).Grow(1).Shrink(1).MinWidth(0)
		if word != "" {
			button(word)
		}
	})
	return tall
}

const translateSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M1.8 3.4 H7.2"/><path d="M4.5 2.2 V3.4"/><path d="M6.2 3.4 C6.2 6.6 4.2 8.6 1.8 9.4"/><path d="M2.9 5.9 C3.4 7.7 5.0 9.0 6.7 9.4"/><path d="M8.6 13.8 L11.4 6.4 L14.2 13.8"/><path d="M9.7 11.4 H13.1"/></g></svg>`

// deepGlyph draws one of the full view's own icons (icons.tsx) in col.
func deepGlyph(c *ui.Context, svg string, col ui.Color, size float32) ui.Element {
	hex := fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B)
	return ui.Image(c, ui.MustParseSVG([]byte(strings.ReplaceAll(svg, "currentColor", hex)))).Size(size, size)
}

// fullTranslateRows is Translate in ⋯ while an agent with a record stands in
// full (TerminalOverlay.tsx · zoomSlots.menu), with its language list, which keeps ⋯ open.
func (s *Store) fullTranslateRows(c *ui.Context, k Ink) {
	a, _ := s.fullAgent()
	if a == nil || s.recordless(a) {
		return
	}
	t := s.trOf(a.ID)
	title := "Translate this checkpoint"
	switch {
	case t.working:
		title = "Translating this checkpoint…"
	case t.showing != nil:
		title = "Showing a translation — pick another language, or show the original"
	}
	// Laid out as every other row of the menu (more_menu.go · moreItem: 6 8 in, a 13 icon, gap 9),
	// so its words line up with theirs (owner 2026-12-19: Translate stood indented); lit as an
	// "on" row is while a translation shows.
	bg, ink := ui.Transparent, k.Ink
	if t.showing != nil {
		bg, ink = k.Gold, k.primaryInk()
	}
	row := ui.Row(c).FillWidth().MinHeight(moreRowH(c)).Padding(6, 8).Gap(9).AlignItems(ui.Center).Background(bg).Key("more-translate").Label(title).Children(func() {
		deepGlyph(c, translateSVG, ink, 13)
		s.moreLabel(c, k, "Translate").TextColor(ink)
	})
	if !t.working {
		tapFeel(row.OnClick(func() { t.menu = !t.menu }), k.Ink, 0)
	} else {
		row.Opacity(0.55)
	}
	if !t.menu {
		return
	}
	ui.Column(c).FillWidth().MaxHeight(300).Padding(4).Background(k.Card).Border(2, k.Rule).Key("translate-menu").Children(func() {
		ui.Scroll(c).FillWidth().MaxHeight(288).Children(func() {
			ui.Column(c).FillWidth().Children(func() {
				if t.showing != nil {
					tapFeel(ui.Row(c).FillWidth().Padding(5, 8).Margin(0, 0, 4, 0).BorderWidth(0, 0, 1.5, 0).BorderColor(k.Rule).Key("tr-original").Label("Show the original").OnClick(func() {
						t.menu = false
						t.clear()
						s.moreOpen = false
					}), k.Ink, 0).Children(func() {
						ui.Text(c, "SHOW THE ORIGINAL").Font(Mono).FontSize(10).LetterSpacing(0.6).TextColor(k.Ink)
					})
				}
				for _, l := range translateLanguages {
					l := l
					r := tapFeel(ui.Row(c).FillWidth().Padding(5, 8).Gap(10).AlignItems(ui.Center).Justify(ui.SpaceBetween).Key("tr-"+l.Code).Label(l.Name).OnClick(func() {
						t.menu = false
						s.moreOpen = false
						s.pickTranslation(a.ID, l.Code)
					}), k.Ink, 0).Children(func() {
						name := ui.Text(c, l.Name).Font(Sans).FontSize(13).TextColor(k.Ink)
						if l.Code == t.language {
							name.FontWeight(700)
						}
						ui.Text(c, l.Label).Font(Sans).FontSize(10).TextColor(k.Ink).Opacity(0.55).NoWrap()
					})
					if l.Code == t.language {
						r.BorderWidth(0, 0, 0, 3).BorderColor(k.SealText)
					}
				}
			})
		})
	})
}
