package app

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// AN ARTIFACT'S FEEDBACK, IN ITS FULL VIEW (design docs/artifact-mcp-design-2026-12-22 · B3;
// src/main/artifact-desk.ts). A card an agent published with the cookrew MCP tools (card.Artifact)
// wears a bar under its page's head and the handoff strip:
//
//	‹ v2 of 3 ›  ·  2 open   …   [Comment] [Feedback] [Ask Atlas to read]
//
// Comment takes the text selected in the page (when there is one) as the place the comment is
// about and opens the feedback panel with it; the panel, to the page's right (a system web view
// shows over anything drawn on it, so the page gives it room), lists the shown version's threads
// and writes a comment or a reply. Writing starts nothing: only "Ask … to read" reaches the agent,
// handing a waiting handoff back or sending it one fixed line (never the comments' words).

// CardArtifact is the artifact a card shows (src/shared/model.ts · BrowserNodeData.artifact).
type CardArtifact struct {
	ID      string `json:"id"`
	Version int    `json:"version"`
	// From is "remote" or "member" for an artifact that is not this machine's own agents' (src/shared/model.ts).
	From string `json:"from,omitempty"`
}

type deskPost struct {
	ID         string  `json:"id"`
	Author     string  `json:"author"`
	AuthorKind string  `json:"authorKind"`
	Body       string  `json:"body"`
	At         float64 `json:"at"`
}

type deskAnchor struct {
	Kind        string `json:"kind"`
	Quote       string `json:"quote"`
	Description string `json:"description"`
}

type deskThread struct {
	ID      string     `json:"id"`
	Version int        `json:"version"`
	Anchor  deskAnchor `json:"anchor"`
	Status  string     `json:"status"`
	Posts   []deskPost `json:"posts"`
}

type deskVersion struct {
	N    int     `json:"n"`
	At   float64 `json:"at"`
	By   string  `json:"by"`
	Note string  `json:"note"`
	Open int     `json:"open"`
}

type deskDetail struct {
	ArtifactID string        `json:"artifactId"`
	Title      string        `json:"title"`
	Head       int           `json:"head"`
	Agent      string        `json:"agent"`
	Versions   []deskVersion `json:"versions"`
	Threads    []deskThread  `json:"threads"`
	Handoff    *struct {
		AgentName string `json:"agentName"`
	} `json:"handoff"`
}

// deskSelection is the text selected in the page, and a little of what stands around it.
type deskSelection struct {
	Quote  string `json:"quote"`
	Prefix string `json:"prefix"`
	Suffix string `json:"suffix"`
}

// deskState is every artifact card's feedback view, by card id.
type deskState struct {
	detail   map[string]*deskDetail
	loadedAt map[string]time.Time
	loading  map[string]bool
	open     map[string]bool
	draft    map[string]*string
	quote    map[string]*deskSelection
	mark     map[string]*deskMark // a box drawn on the page (artifact_mark.go)
	marking  map[string]bool
	replyTo  map[string]string
	said     map[string]string
	sending  map[string]bool
}

const (
	deskBarH      = 36
	deskPanelW    = 320
	deskPanelMinW = 700
	deskStale     = 8 * time.Second
	deskQuoteMax  = 140
)

// deskSelectionScript answers the page's selection, or null.
const deskSelectionScript = `(() => {
  const s = window.getSelection && window.getSelection();
  const q = s ? s.toString().trim() : '';
  if (!q) return null;
  const all = document.body ? document.body.innerText : '';
  const i = all.indexOf(q);
  return { quote: q.slice(0, 1000), prefix: i > 0 ? all.slice(Math.max(0, i - 60), i) : '', suffix: i >= 0 ? all.slice(i + q.length, i + q.length + 60) : '' };
})()`

func (d *deskState) init() {
	if d.detail != nil {
		return
	}
	d.detail = map[string]*deskDetail{}
	d.loadedAt = map[string]time.Time{}
	d.loading = map[string]bool{}
	d.open = map[string]bool{}
	d.draft = map[string]*string{}
	d.quote = map[string]*deskSelection{}
	d.mark = map[string]*deskMark{}
	d.marking = map[string]bool{}
	d.replyTo = map[string]string{}
	d.said = map[string]string{}
	d.sending = map[string]bool{}
}

// deskSrc is the machine's desk: the owner's, or a room member's through the room's door.
func (s *Store) deskSrc() source.ArtifactDesk {
	if s.update == nil {
		return nil
	}
	src, _ := s.src.(source.ArtifactDesk)
	return src
}

func (s *Store) deskCtx() context.Context {
	if s.ctx != nil {
		return s.ctx
	}
	return context.Background()
}

// deskDetailFor is the card's feedback as last read, read again when it is stale (UI thread).
func (s *Store) deskDetailFor(card Card, phone bool) *deskDetail {
	d := &s.artDesk
	d.init()
	src := s.deskSrc()
	if src == nil || card.Artifact == nil {
		return nil
	}
	held := d.detail[card.ID]
	stale := held == nil || time.Since(d.loadedAt[card.ID]) > deskStale || held.Head < card.Artifact.Version
	if stale && !d.loading[card.ID] {
		d.loading[card.ID] = true
		id := card.ID
		ctx := s.deskCtx()
		go func() {
			c, cancel := context.WithTimeout(ctx, 10*time.Second)
			raw, err := src.DeskDetail(c, id)
			cancel()
			s.update(func() {
				d.loading[id] = false
				d.loadedAt[id] = time.Now()
				var got deskDetail
				if err == nil && json.Unmarshal(raw, &got) == nil && got.ArtifactID != "" {
					d.detail[id] = &got
					// The first time a card with comments is read, the panel opens with them (as a
					// review sidebar does); Hide feedback closes it for the rest of the session.
					if _, said := d.open[id]; !phone && !said && len(got.Threads) > 0 {
						d.open[id] = true
					}
				}
			})
		}()
	}
	return held
}

// deskDo runs one of the desk's calls off the UI thread, then says what happened and reads the card again.
func (s *Store) deskDo(cardID string, call func(context.Context, source.ArtifactDesk) (json.RawMessage, error), done func(raw json.RawMessage, err error) string) {
	src := s.deskSrc()
	if src == nil {
		return
	}
	d := &s.artDesk
	ctx := s.deskCtx()
	go func() {
		c, cancel := context.WithTimeout(ctx, 15*time.Second)
		raw, err := call(c, src)
		cancel()
		s.update(func() {
			if done != nil {
				d.said[cardID] = done(raw, err)
			} else if err != nil {
				d.said[cardID] = err.Error()
			}
			d.loadedAt[cardID] = time.Time{} // read again at the next frame
		})
	}()
}

// deskComment reads the page's selection, then opens the panel with it as the comment's place.
func (s *Store) deskComment(card Card) {
	d := &s.artDesk
	d.init()
	id := card.ID
	d.open[id] = true
	d.replyTo[id] = ""
	native := s.Native
	if native == nil {
		return
	}
	ctx := s.deskCtx()
	go func() {
		c, cancel := context.WithTimeout(ctx, 3*time.Second)
		raw, err := native.Run(c, id, NativeOp{Op: "read", Expr: deskSelectionScript})
		cancel()
		if err != nil || raw == nil {
			return
		}
		b, _ := json.Marshal(raw)
		var sel deskSelection
		if json.Unmarshal(b, &sel) != nil || sel.Quote == "" {
			return
		}
		s.update(func() { d.quote[id] = &sel })
	}()
}

// deskSend posts the panel's words: a reply to the thread it answers, else a new comment on the
// shown version, about the selected text when there is one.
func (s *Store) deskSend(card Card, shown int) {
	d := &s.artDesk
	draft := d.draft[card.ID]
	if draft == nil || strings.TrimSpace(*draft) == "" || d.sending[card.ID] || s.deskSrc() == nil {
		return
	}
	id, body := card.ID, *draft
	thread, quote, mark := d.replyTo[id], d.quote[id], d.mark[id]
	input := map[string]any{"version": shown, "body": body}
	if mark != nil {
		input["anchor"] = markAnchor(mark, body)
	} else if quote != nil {
		input["anchor"] = map[string]any{"kind": "text", "quote": quote.Quote, "prefix": quote.Prefix, "suffix": quote.Suffix}
	}
	d.sending[id] = true
	d.said[id] = ""
	s.deskDo(id, func(c context.Context, src source.ArtifactDesk) (json.RawMessage, error) {
		if thread != "" {
			return src.DeskReply(c, thread, body)
		}
		return src.DeskComment(c, id, input)
	}, func(_ json.RawMessage, err error) string {
		d.sending[id] = false
		if err != nil {
			return err.Error()
		}
		if *draft == body {
			*draft = ""
			if d.replyTo[id] == thread && d.quote[id] == quote {
				d.replyTo[id], d.quote[id] = "", nil
			}
			if mark != nil && d.mark[id] == mark {
				s.deskMarkClear(card)
			}
		}
		return "Feedback saved."
	})
}

// deskAskRead asks the agent to read the feedback (a waiting handoff is handed back).
func (s *Store) deskAskRead(card Card, agent string) {
	s.deskDo(card.ID, func(c context.Context, src source.ArtifactDesk) (json.RawMessage, error) {
		return src.DeskAskRead(c, card.ID)
	}, func(raw json.RawMessage, err error) string {
		if err != nil {
			return err.Error()
		}
		var said struct {
			How string `json:"how"`
		}
		_ = json.Unmarshal(raw, &said)
		if said.How == "handed-back" {
			return "Handed back to " + agent + " to read."
		}
		return "Asked " + agent + " to read your feedback."
	})
}

// deskShow points the card at another version.
func (s *Store) deskShow(card Card, n int) {
	s.deskDo(card.ID, func(c context.Context, src source.ArtifactDesk) (json.RawMessage, error) {
		return src.DeskView(c, card.ID, n)
	}, nil)
}

// deskOpenOn is the unresolved threads of version n.
func deskOpenOn(det *deskDetail, n int) int {
	open := 0
	for _, t := range det.Threads {
		if t.Version == n && t.Status == "open" {
			open++
		}
	}
	return open
}

func clip(v string, n int) string {
	r := []rune(v)
	if len(r) <= n {
		return v
	}
	return string(r[:n-1]) + "…"
}

// deskKey is one of the bar's small keys.
func deskKey(c *ui.Context, k Ink, key, label, tip string, strong bool, do func()) ui.Element {
	bg, fg := k.Card, k.Ink
	if strong {
		bg, fg = k.Ink, k.Card
	}
	return tapButton(ui.Row(c.Key(key)).Height(26).Padding(0, 10).Radius(k.R(13)).AlignItems(ui.Center).
		Background(bg).InsetShadow(0, 0, 0, 1, k.Hair2).Label(label).Tooltip(tip).Children(func() {
		ui.Text(c, label).Font(Sans).FontSize(12).FontWeight(600).TextColor(fg).NoWrap()
	}), k.Ink, k.R(13), false, do)
}

// artifactBar is the bar over an artifact card's page; it answers the room it took (0: not an
// artifact, or not this person's to comment on).
func (s *Store) artifactBar(c *ui.Context, k Ink, card Card, w, top float32) float32 {
	if card.Artifact == nil {
		return 0
	}
	phone := deskPhone(c)
	det := s.deskDetailFor(card, phone)
	if det == nil {
		return 0
	}
	if phone {
		return s.phoneArtifactBar(c, k, card, det, w, top)
	}
	d := &s.artDesk
	shown := card.Artifact.Version
	agent := det.Agent
	open := deskOpenOn(det, shown)
	ui.Row(c.Key("artifact-bar-"+card.ID)).Absolute().Left(0).Top(top).Size(w, deskBarH).Padding(0, 10).Gap(8).AlignItems(ui.Center).
		Background(k.Paper2).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
		tapButton(ui.Box(c.Key("artifact-older-"+card.ID)).Size(22, 22).AlignItems(ui.Center).Justify(ui.Center).Label("Older version").Children(func() {
			ui.Text(c, "‹").Font(Sans).FontSize(15).TextColor(k.InkSoft)
		}), k.Ink, k.R(11), shown <= 1, func() { s.deskShow(card, shown-1) })
		words := "v" + strconv.Itoa(shown) + " of " + strconv.Itoa(det.Head)
		col := k.Ink
		if shown < det.Head {
			words += " · older, read only"
			col = k.Wait
		}
		ui.Text(c, words).Font(Mono).FontSize(11.5).FontWeight(600).TextColor(col).NoWrap()
		tapButton(ui.Box(c.Key("artifact-newer-"+card.ID)).Size(22, 22).AlignItems(ui.Center).Justify(ui.Center).Label("Newer version").Children(func() {
			ui.Text(c, "›").Font(Sans).FontSize(15).TextColor(k.InkSoft)
		}), k.Ink, k.R(11), shown >= det.Head, func() { s.deskShow(card, shown+1) })
		ui.Text(c, strconv.Itoa(open)+" open").Font(Sans).FontSize(11.5).TextColor(k.Muted).NoWrap()
		if said := d.said[card.ID]; said != "" {
			ui.Text(c, said).Font(Sans).FontSize(11.5).TextColor(k.Muted).SingleLine().Grow(1).Shrink(1).MinWidth(0)
		} else {
			ui.Box(c).Grow(1)
		}
		deskKey(c, k, "artifact-comment-"+card.ID, "Comment", "Comment on the selected text, or on the whole artifact", false, func() { s.deskComment(card) })
		if s.Native != nil && !d.marking[card.ID] {
			deskKey(c, k, "artifact-mark-"+card.ID, "Mark", "Drag a box over part of the page and comment on it", false, func() { s.deskMarkStart(card) })
		}
		feedback := "Feedback"
		if d.open[card.ID] {
			feedback = "Hide feedback"
		}
		deskKey(c, k, "artifact-feedback-"+card.ID, feedback, "The comments on this version", false, func() { d.open[card.ID] = !d.open[card.ID] })
		if det.Handoff == nil && s.member == nil {
			deskKey(c, k, "artifact-ask-"+card.ID, "Ask "+agent+" to read", agent+" reads your feedback when you ask; comments alone never start it", true, func() { s.deskAskRead(card, agent) })
		}
	})
	return deskBarH
}

// deskPanelUnderH is the panel's height under a narrow page of height h: about half, at most 360.
func deskPanelUnderH(h float32) float32 {
	return min(max(h*0.5, 180), 360, h)
}

// deskPanelWidth is the room the feedback panel takes from the page: none while it is closed,
// its column on a wide page, and the whole width on a narrow one (where it goes under the page).
func (s *Store) deskPanelWidth(card Card, w float32) float32 {
	if card.Artifact == nil || !s.artDesk.open[card.ID] || s.artDesk.detail[card.ID] == nil {
		return 0
	}
	if w < deskPanelMinW {
		return w
	}
	return deskPanelW
}

// deskPanel is the shown version's threads and the box that writes to them, at x, pw×ph.
func (s *Store) deskPanel(c *ui.Context, k Ink, card Card, x, top, pw, ph float32, phone bool) {
	d := &s.artDesk
	det := d.detail[card.ID]
	if det == nil || card.Artifact == nil {
		return
	}
	shown := card.Artifact.Version
	if d.draft[card.ID] == nil {
		d.draft[card.ID] = new(string)
	}
	draft := d.draft[card.ID]
	inner := pw - 24
	panel := ui.Column(c.Key("artifact-panel-"+card.ID)).Size(pw, ph).Background(k.Paper2)
	if phone {
		panel.Radius(k.R(14)).Border(1, k.Hair).Clip()
	} else {
		panel.BorderWidth(0, 0, 0, 1).BorderColor(k.Hair)
	}
	At(panel.Children(func() {
		if phone {
			s.phoneDeskHead(c, k, card, det)
		} else {
			ui.Row(c).Height(36).Shrink(0).Padding(0, 12).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "Feedback · v"+strconv.Itoa(shown)).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink).Grow(1)
				for _, v := range det.Versions {
					if v.N != shown && v.Open > 0 {
						n := v.N
						tapButton(ui.Box(c.Key("artifact-panel-v-"+strconv.Itoa(n))).Padding(2, 6).Label("Version "+strconv.Itoa(n)).Children(func() {
							ui.Text(c, "v"+strconv.Itoa(n)+": "+strconv.Itoa(v.Open)).Font(Mono).FontSize(10.5).TextColor(k.Wait)
						}), k.Ink, k.R(6), false, func() { s.deskShow(card, n) })
					}
				}
			})
		}
		ui.Scroll(c).Width(pw).Grow(1).MinHeight(0).Label("Threads").Children(func() {
			ui.Column(c).Width(pw).Padding(0, 12, 12, 12).Gap(8).Children(func() {
				some := false
				for _, t := range det.Threads {
					if t.Version != shown {
						continue
					}
					some = true
					s.deskThreadRow(c, k, card, t, inner)
				}
				if !some {
					ui.Text(c, "No comments on this version yet.").Font(Sans).FontSize(12).TextColor(k.Muted).Width(inner)
				}
			})
		})
		// Keep this keyed field mounted while the height changes. Only the threads scroll.
		ui.Column(c.Key("artifact-composer-"+card.ID)).Width(pw).Shrink(0).Padding(8, 12, 12, 12).Gap(6).BorderWidth(1, 0, 0, 0).BorderColor(k.Hair).Children(func() {
			if reply := d.replyTo[card.ID]; reply != "" {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					ui.Text(c, "Replying in a thread").Font(Sans).FontSize(11).TextColor(k.Muted).Grow(1)
					tapButton(ui.Box(c.Key("artifact-reply-cancel")).Padding(2, 6).Label("Cancel reply").Children(func() {
						ui.Text(c, "×").Font(Sans).FontSize(13).TextColor(k.Muted)
					}), k.Ink, k.R(6), false, func() { d.replyTo[card.ID] = "" })
				})
			} else if m := d.mark[card.ID]; m != nil {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					words := "Marked area"
					if m.UnderText != "" {
						words += ": “" + clip(m.UnderText, deskQuoteMax) + "”"
					}
					ui.Text(c, words).Font(Sans).FontSize(11.5).TextColor(k.InkSoft).MaxLines(2).Grow(1).Shrink(1).MinWidth(0)
					tapButton(ui.Box(c.Key("artifact-mark-clear")).Padding(2, 6).Label("Clear the marked area").Children(func() {
						ui.Text(c, "×").Font(Sans).FontSize(13).TextColor(k.Muted)
					}), k.Ink, k.R(6), false, func() { s.deskMarkClear(card) })
				})
			} else if q := d.quote[card.ID]; q != nil {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					ui.Text(c, "“"+clip(q.Quote, deskQuoteMax)+"”").Font(Sans).FontSize(11.5).TextColor(k.InkSoft).MaxLines(2).Grow(1).Shrink(1).MinWidth(0)
					tapButton(ui.Box(c.Key("artifact-quote-clear")).Padding(2, 6).Label("Comment on the whole artifact instead").Children(func() {
						ui.Text(c, "×").Font(Sans).FontSize(13).TextColor(k.Muted)
					}), k.Ink, k.R(6), false, func() { d.quote[card.ID] = nil })
				})
			}
			imeTextAreaBase(c.Key("artifact-draft-"+card.ID), draft).Width(inner).Height(64).Padding(6, 8).Radius(k.R(8)).
				Background(k.Card).Border(1, k.Rule).Font(Sans).FontSize(12.5).TextColor(k.Ink).CaretColor(k.Ink).
				Placeholder("Write a comment…").PlaceholderColor(k.Muted).Label("Write a comment")
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				if phone {
					ui.Text(c, d.said[card.ID]).Font(Sans).FontSize(11.5).TextColor(k.InkSoft).Grow(1).Shrink(1).MinWidth(0).MaxLines(2)
					label := "Send"
					if d.sending[card.ID] {
						label = "Saving…"
					}
					phoneDeskKey(c, k, "artifact-send-"+card.ID, label, func() { s.deskSend(card, shown) })
					return
				}
				ui.Box(c).Grow(1)
				deskKey(c, k, "artifact-send-"+card.ID, "Send", "Save the feedback", true, func() { s.deskSend(card, shown) })
			})
		})
	}), float64(x), float64(top))
}

// deskThreadRow is one thread: its place, its posts, and its keys.
func (s *Store) deskThreadRow(c *ui.Context, k Ink, card Card, t deskThread, inner float32) {
	d := &s.artDesk
	resolved := t.Status == "resolved"
	ui.Column(c.Key("artifact-thread-"+t.ID)).Width(inner).Padding(8, 10).Gap(4).Radius(k.R(8)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		place := "On the whole artifact"
		switch t.Anchor.Kind {
		case "text":
			place = "“" + clip(t.Anchor.Quote, deskQuoteMax) + "”"
		case "mark":
			place = "Marked: " + clip(t.Anchor.Description, deskQuoteMax)
		}
		ui.Text(c, place).Font(Sans).FontSize(11).Italic().TextColor(k.Muted).Width(inner - 20).MaxLines(3)
		for _, p := range t.Posts {
			who := p.Author
			if p.AuthorKind == "agent" {
				who += " (agent)"
			}
			ui.Text(c, who).Font(Sans).FontSize(11).FontWeight(700).TextColor(k.InkSoft)
			ui.Text(c, p.Body).Font(Sans).FontSize(12.5).TextColor(k.Ink).Width(inner - 20)
		}
		ui.Row(c).Gap(10).Children(func() {
			tapButton(ui.Box(c.Key("artifact-reply-"+t.ID)).Label("Reply").Children(func() {
				ui.Text(c, "Reply").Font(Sans).FontSize(11).FontWeight(600).TextColor(k.SealText)
			}), k.Ink, k.R(4), false, func() { d.replyTo[card.ID] = t.ID; d.quote[card.ID] = nil })
			label := "Resolve"
			if resolved {
				label = "Reopen"
			}
			id := t.ID
			tapButton(ui.Box(c.Key("artifact-resolve-"+t.ID)).Label(label).Children(func() {
				ui.Text(c, label).Font(Sans).FontSize(11).FontWeight(600).TextColor(k.SealText)
			}), k.Ink, k.R(4), false, func() {
				s.deskDo(card.ID, func(ctx context.Context, src source.ArtifactDesk) (json.RawMessage, error) {
					return src.DeskResolve(ctx, id, !resolved)
				}, nil)
			})
			if resolved {
				ui.Text(c, "resolved").Font(Mono).FontSize(10).TextColor(k.Moss)
			}
		})
	})
}
