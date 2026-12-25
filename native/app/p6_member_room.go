package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A MEMBER'S VIEW OF ANOTHER ACCOUNT'S SANDBOX (room-chat/MemberRoomView.tsx,
// MemberCards.tsx, room-chat.css): opened with OPEN on Shared with you, over
// the stage (z 46, as another machine's view). The head (‹, the agent's name,
// the workspace and whose sandbox, the members and ⋯), the lede, and the canvas:
// the agent's CHAT (every line of the room as said: a member reads no
// transcript) with its box, and beside it the room's browsers (their pictures,
// asked every 4 s) and notes (read, and written while the room is open). The
// room itself is held by P7's store (p7MemberRoom); the cards are read here.

const (
	p6CardsEvery = 10 * time.Second // MemberCards.tsx · CARDS_EVERY_MS
	p6ThumbEvery = 4 * time.Second  // THUMB_EVERY_MS
)

type p6Member struct {
	draft     string
	busy      bool
	said      string // a send refused (ChatError)
	cards     *source.MemberCards
	cardsErr  string
	cardsAt   time.Time
	cardsBusy bool
	newSaid   string
	thumbs    map[string]*p6Thumb
	notes     map[string]*p6Note
	// A browser this member may use (operable): its address, its typed line, and the last refusal.
	addr, typed, browseSaid map[string]string
}

type p6Thumb struct {
	pic     ui.ImageSource
	w, h    int
	version float64
	at      time.Time
	busy    bool
}

type p6Note struct {
	read          bool
	content       string
	draft, author string
	busy          bool
	said          string
}

// p6CardAnswer is a chat:card-* answer: {ok, value} or {ok: false, error}.
type p6CardAnswer struct {
	OK    bool            `json:"ok"`
	Value json.RawMessage `json:"value"`
	Error string          `json:"error"`
}

func (s *Store) p6CardCall(channel string, args []any, then func(p6CardAnswer)) {
	chat, ok := s.roomChat()
	if !ok {
		then(p6CardAnswer{Error: "failed"})
		return
	}
	later(s, 30*time.Second, func(ctx context.Context) (json.RawMessage, error) { return chat.ChatCardCall(ctx, channel, args...) },
		func(raw json.RawMessage, err error) {
			var a p6CardAnswer
			if err != nil || json.Unmarshal(raw, &a) != nil {
				a = p6CardAnswer{Error: "offline"}
			}
			if s.update == nil {
				return
			}
			s.update(func() { then(a) })
		})
}

// p6MemberCardsRead is useMemberCards: now, then every 10 s while the view is open.
func (s *Store) p6MemberCardsRead(deviceID string) {
	m := &s.p6.member
	chat, ok := s.roomChat()
	if !ok || m.cardsBusy || (!m.cardsAt.IsZero() && time.Since(m.cardsAt) < p6CardsEvery) {
		return
	}
	m.cardsBusy = true
	later(s, 30*time.Second, func(ctx context.Context) (source.ChatAnswer[source.MemberCards], error) {
		return chat.ChatCards(ctx, deviceID)
	},
		func(a source.ChatAnswer[source.MemberCards], err error) {
			if s.update == nil {
				return
			}
			s.update(func() { s.p6CardsLanded(deviceID, a, err) })
		})
}

// p6CardsLanded is the cards read's answer, on the UI's own turn.
func (s *Store) p6CardsLanded(deviceID string, a source.ChatAnswer[source.MemberCards], err error) {
	m := &s.p6.member
	if s.update == nil {
		return
	}
	{
		{
			if p := s.p7MemberPlace(); p == nil || p.DeviceID != deviceID {
				return
			}
			m.cardsBusy, m.cardsAt = false, time.Now()
			switch {
			case err != nil:
				m.cardsErr = "offline"
			case !a.OK:
				m.cardsErr = a.Error
			default:
				v := a.Value
				m.cards, m.cardsErr = &v, ""
			}
		}
	}
}

// p6MemberRoomView is MemberRoomView over the stage (w × h, under the window's title line).
func (s *Store) p6MemberRoomView(c *ui.Context, k Ink, w, h float64) {
	row := s.p7MemberPlace()
	if row == nil {
		steadyGap(c)
		return
	}
	// Esc leaves the room. Where the room's own app stands it has Esc first (p6RoomAppView): what is
	// open in it closes before the room is left, as on this machine and on another of the account.
	// Taken here first, Esc in a sandbox left the room from an artifact's full screen (owner 12-25).
	if a := s.p6.roomApp; (a == nil || a.st == nil) && !s.p7RoomUI.Open && c.Shortcut(0, ui.KeyEscape) {
		s.p6LeaveRoom()
		steadyGap(c)
		return
	}
	// The room as the owner's app draws it, where this window has the room's door (p6_room_app.go).
	if s.p6RoomAppView(c, row, w, h) {
		return
	}
	key, st := s.p7MemberRoom(row.DeviceID)
	s.p6MemberCardsRead(row.DeviceID)
	m := &s.p6.member
	owner, agent, collab := row.Owner, "agent", false
	var members []source.ChatMember
	var present []string
	if st.Kind == "ready" {
		owner, agent, collab, members, present = st.Room.Owner, st.Room.AgentName, st.Room.Collab, st.Room.Members, st.Room.Present
	}
	// Why words cannot be said (MemberRoom · roomStopped, stopped, closed).
	stopped := ""
	switch {
	case st.Kind == "failed":
		stopped = st.Error
	case st.Kind == "ready" && st.Error != "":
		stopped = st.Error
	case st.Kind == "ready" && row.State == "ended":
		stopped = "room_ended"
	}
	if stopped == "" && m.cardsErr == "removed" {
		stopped = "removed"
	}
	closed := stopped == "room_ended" || stopped == "removed" || stopped == "no_room"
	sentence := m.said
	if sentence == "" {
		sentence = stopped
	}
	fw, fh := float32(w), float32(h)
	half := fw / 2

	ui.Box(c).Absolute().Left(0).Top(0).Size(fw, fh).ZIndex(46).Background(k.Paper).Clip().OnClick(func() {}).
		Label(row.Workspace + ", @" + row.Owner + "'s sandbox").Children(func() {
		// The head (.zv-fv-head): ‹, who, and at the right the members and ⋯.
		ui.Row(c).Absolute().Left(0).Top(0).Size(fw, 54).Padding(4, 10, 10, 10).Gap(12).AlignItems(ui.Center).Children(func() {
			p6LookCorner(c, k, "‹", "Back to devices", 1, s.p6LeaveRoom).Height(28)
			ui.Column(c).Gap(3).Children(func() {
				ui.Text(c, agent).Font(k.face()).FontSize(21).FontWeight(600).LetterSpacing(0.21).LineHeight(1.15).TextColor(k.Ink).NoWrap()
				ui.Row(c).Gap(10).Children(func() {
					for _, t := range []string{row.Workspace, "Room · @" + owner + "’s sandbox"} {
						ui.Text(c, Caps(t)).Font(Mono).FontSize(10.5).LetterSpacing(1.05).LineHeight(1.2).TextColor(k.Muted).NoWrap().Translate(0, -3)
					}
				})
			})
		})
		ui.Row(c).Absolute().Right(0).Top(20).Gap(10).AlignItems(ui.Center).Children(func() {
			if st.Kind == "ready" {
				p6RoomMembers(c, k, owner, members, present, 1).Margin(0)
			} else {
				steadyGap(c)
			}
			dev := row.DeviceID
			p6LookCorner(c, k, "⋯", "Members", 1, func() { s.p7RoomSheetOpen(dev) }).Height(28)
		})
		// The lede (.cr-room-view-lede.cr-member-banner).
		lede := p7RoomCopy.MemberLede(owner)
		if collab {
			lede = p7RoomCopy.MemberLedeCollab(owner)
		}
		ui.Box(c).Absolute().Left(0).Top(54).Size(fw, 28).Background(ui.RGBA(0, 0, 0, 0.03)).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2).Padding(6, 14).Children(func() {
			p1BodyLift(ui.Text(c, lede).Font(Sans).FontSize(12).FixedLineHeight(16).TextColor(k.Ink).NoWrap(), 12, 16)
		})
		top := float32(82)
		// The agent's column: the CHAT on the card's paper, the sentence, the box.
		box := float32(51)
		say := float32(0)
		if sentence != "" {
			say = 23.8
		}
		ui.Box(c).Absolute().Left(half-1).Top(top).Size(1, fh-top).Background(k.Hair2)
		ui.Scroll(c).Absolute().Left(0).Top(top).Size(half-1, fh-top-box-say).Background(k.Card).Children(func() {
			ui.Column(c).Width(half-1).Padding(20, 20, 44, 20).Gap(8).Children(func() {
				if st.Kind == "loading" {
					ui.Text(c, "Reading the room…").Font(Sans).FontSize(12).TextColor(k.InkSoft)
				}
				for _, msg := range st.Messages {
					s.p6RoomLine(c, k, msg, half-1-40)
				}
			})
		})
		if sentence != "" {
			ui.Box(c).Absolute().Left(0).Top(fh-box-say).Size(half-1, say).Padding(4, 14).Children(func() {
				p1BodyLift(ui.Text(c, p7ChatErrorSentence(sentence, owner)).Font(Sans).FontSize(12).FixedLineHeight(16).TextColor(k.legible(p1Danger)).NoWrap(), 12, 16)
			})
		} else {
			steadyGap(c)
		}
		hint := p7RoomCopy.MemberHint
		if collab {
			hint = p7RoomCopy.Hint
		}
		if closed && sentence != "" {
			hint = p7ChatErrorSentence(sentence, owner)
		}
		send := func() { s.p6MemberSend(key, row.DeviceID, closed) }
		ui.Row(c).Absolute().Left(0).Top(fh-box).Size(half-1, box).Padding(9, 14, 12, 14).Gap(8).BorderWidth(1, 0, 0, 0).BorderColor(k.Hair2).Children(func() {
			imeTextInputBase(c.Key("room-box-"+row.DeviceID), &m.draft).Label("Message the room").Placeholder(hint).PlaceholderColor(k.Muted).
				Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(3)).Padding(6, 8).Height(30).Grow(1).
				Disabled(closed).OnSubmit(send)
			p6WsButton(c, k, "SEND", closed || m.busy || strings.TrimSpace(m.draft) == "", send)
		})
		// The cards beside it (MemberCardsColumn).
		ui.Scroll(c).Absolute().Left(half).Top(top).Size(fw-half, fh-top).Children(func() {
			s.p6MemberCards(c, k, row.DeviceID, owner, fw-half, closed)
		})
	})
}

// p6Text is a map entry as an input's text: ui.TextInputBase edits what it is given.
func p6Text(m map[string]string, key string) *string {
	v := m[key]
	return &v
}

// p6WsButton is .cr-ws-cancel: 9 px mono tracked 0.08em in muted, a hair edge, 3 round, 6 10 in.
func p6WsButton(c *ui.Context, k Ink, word string, disabled bool, click func()) ui.Element {
	b := ui.Box(c).Height(30).Padding(0, 10).Radius(k.R(3)).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Key("ws-btn-" + word).Label(word)
	if disabled {
		b.Opacity(0.5)
	} else {
		tapFeel(b.OnClick(click), k.Ink, k.R(3))
	}
	return b.Children(func() {
		ui.Text(c, word).Font(Mono).FontSize(9).LetterSpacing(0.72).LineHeight(1).TextColor(k.Muted).NoWrap().Padding(0, 0, 1, 0)
	})
}

// p6RoomLine is RoomLines.tsx · RoomLine as a member reads it: a member's words in
// the prompt's bubble on the right with who said it; the agent's in its own bubble.
func (s *Store) p6RoomLine(c *ui.Context, k Ink, msg source.RoomMessage, inner float32) {
	if msg.Author.Role == "agent" {
		ui.Row(c).Gap(8).AlignItems(ui.Start).Children(func() {
			ui.Box(c).Size(30, 30).Radius(k.R(15)).Background(k.Paper).Border(1, k.Hair2)
			ui.Box(c).MaxWidth(inner-38-56).Padding(9, 12).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(4), k.R(16), k.R(16), k.R(16)).Children(func() {
				p1BodyLift(ui.Text(c, msg.Text).Font(Sans).FontSize(13.5).FixedLineHeight(20.25).TextColor(k.Ink).Wrap().MaxWidth(inner-38-56-26), 13.5, 20.25)
			})
		})
		return
	}
	ui.Row(c).Width(inner).Justify(ui.End).Children(func() {
		ui.Column(c).MaxWidth(inner*0.8).Padding(8, 12).Background(k.GoldSoft).Radius(k.R(16), k.R(16), k.R(4), k.R(16)).Children(func() {
			ui.Row(c).Gap(5).AlignItems(ui.Center).Margin(0, 0, 2, 0).Children(func() {
				p7RoomAvatar(c, k, msg.Author.Username, 16, false, false)
				ui.Text(c, "@"+msg.Author.Username).Font(Mono).FontSize(11).LineHeight(1.3).TextColor(k.Muted).NoWrap().Translate(0, -1)
			})
			p1BodyLift(ui.Text(c, msg.Text).Font(Sans).FontSize(13.5).FixedLineHeight(19.575).TextColor(k.Ink).Wrap().MaxWidth(inner*0.8-24), 13.5, 19.575)
		})
	})
}

// p6MemberSend is MemberRoom · send: a line, or with @agent an ask (composerRoute).
func (s *Store) p6MemberSend(key, deviceID string, closed bool) {
	m := &s.p6.member
	words := strings.TrimSpace(m.draft)
	chat, ok := s.roomChat()
	if words == "" || m.busy || closed || !ok {
		return
	}
	m.busy, m.said = true, ""
	ask := p7ComposerRoute("member", words) == "ask"
	later(s, 30*time.Second, func(ctx context.Context) (source.ChatAnswer[source.RoomMessage], error) {
		if ask {
			return chat.ChatSend(ctx, deviceID, words)
		}
		return chat.ChatPost(ctx, deviceID, words)
	}, func(a source.ChatAnswer[source.RoomMessage], err error) {
		if s.update == nil {
			return
		}
		s.update(func() {
			m.busy = false
			switch {
			case err != nil:
				m.said = "offline"
			case !a.OK:
				m.said = a.Error
			default:
				m.draft = ""
				s.roomHeard(key, a.Value)
			}
		})
	})
}

// p6MemberCards is MemberCardsColumn: NEW NOTE while open, then each browser and note (memberMaySee).
func (s *Store) p6MemberCards(c *ui.Context, k Ink, deviceID, owner string, w float32, closed bool) {
	m := &s.p6.member
	inner := w - 28
	ui.Column(c).Width(w).Padding(12, 14, 24, 14).Gap(12).Children(func() {
		if !closed {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				p6WsButton(c, k, "NEW NOTE", false, func() {
					m.newSaid = ""
					s.p6CardCall("chat:card-note-new", []any{deviceID, ""}, func(a p6CardAnswer) {
						if a.OK {
							m.cardsAt = time.Time{}
						} else {
							m.newSaid = a.Error
						}
					})
				}).Height(26)
				if m.newSaid != "" {
					ui.Text(c, p7ChatErrorSentence(m.newSaid, owner)).Font(Sans).FontSize(12).TextColor(k.InkSoft)
				}
			})
		}
		var shown []source.MemberCard
		if m.cards != nil {
			for _, cd := range m.cards.Cards {
				if cd.Kind == "browser" || cd.Kind == "note" {
					shown = append(shown, cd)
				}
			}
		}
		if len(shown) == 0 {
			p1BodyLift(ui.Text(c, "Nothing else is on this room’s canvas yet.").Font(Sans).FontSize(12).FixedLineHeight(16.8).TextColor(k.InkSoft), 12, 16.8)
		}
		for _, cd := range shown {
			card := cd
			ui.Column(c).Width(inner).Padding(10).Gap(6).Radius(k.R(8)).Border(1, k.Hair2).Background(ui.RGBA(255, 255, 255, 0.6)).
				Label(card.Name + ", " + card.Kind).Children(func() {
				about := "browser · " + shownOr(card.Title, card.URL)
				if card.Kind == "note" {
					about = s.p6NoteAbout(card, closed)
				}
				ui.Row(c).Gap(8).AlignItems(ui.End).Children(func() {
					p1BodyLift(ui.Text(c, card.Name).Font(Sans).FontSize(16).FontWeight(700).FixedLineHeight(20).TextColor(k.Ink).NoWrap(), 16, 20)
					ui.Text(c, about).Font(Mono).FontSize(11).LineHeight(1.3).TextColor(k.Muted).SingleLine().Padding(0, 0, 2, 0)
				})
				if card.Kind == "browser" {
					s.p6BrowserCard(c, k, deviceID, owner, card, inner-20, closed)
				} else {
					s.p6NoteCard(c, k, deviceID, owner, card, inner-20, closed)
				}
			})
		}
	})
}

// p6BrowserCard is MemberBrowserCard: its picture every 4 s while the room is open, and who may use it.
func (s *Store) p6BrowserCard(c *ui.Context, k Ink, deviceID, owner string, card source.MemberCard, w float32, closed bool) {
	m := &s.p6.member
	if m.thumbs == nil {
		m.thumbs = map[string]*p6Thumb{}
	}
	th := m.thumbs[card.ID]
	if th == nil {
		th = &p6Thumb{}
		m.thumbs[card.ID] = th
	}
	if !closed && !th.busy && (th.at.IsZero() || time.Since(th.at) > p6ThumbEvery) {
		th.busy = true
		s.p6CardCall("chat:card-thumb", []any{deviceID, card.ID}, func(a p6CardAnswer) {
			th.busy, th.at = false, time.Now()
			var v *struct {
				Type    string  `json:"type"`
				Data    string  `json:"data"`
				Version float64 `json:"version"`
			}
			if !a.OK || json.Unmarshal(a.Value, &v) != nil || v == nil || (th.pic != nil && v.Version == th.version) {
				return
			}
			raw, err := base64.StdEncoding.DecodeString(v.Data)
			if err != nil {
				return
			}
			if img, _, err := image.Decode(bytes.NewReader(raw)); err == nil {
				th.pic, th.version = ui.NewBitmap(img), v.Version
				th.w, th.h = img.Bounds().Dx(), img.Bounds().Dy()
			}
		})
	}
	usable := card.Operable && !closed
	if m.addr == nil {
		m.addr, m.typed, m.browseSaid = map[string]string{}, map[string]string{}, map[string]string{}
	}
	if _, ok := m.addr[card.ID]; !ok {
		m.addr[card.ID] = card.URL
	}
	act := func(browse map[string]any) {
		delete(m.browseSaid, card.ID)
		s.p6CardCall("chat:card-browse", []any{deviceID, card.ID, browse}, func(a p6CardAnswer) {
			if !a.OK {
				m.browseSaid[card.ID] = shownOr(a.Error, "failed")
				return
			}
			// The picture shows the press soon after (MemberCards · THUMB_AFTER_ACTION_MS).
			th.at = time.Now().Add(p6ThumbEvery - 600*time.Millisecond)
		})
	}
	if usable {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			imeTextInputBase(c.Key("room-url-"+card.ID), p6Text(m.addr, card.ID)).Label(card.Name+" address").Font(Mono).FontSize(12).
				TextColor(k.Ink).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(3)).Padding(6, 8).Height(26).Grow(1).
				OnSubmit(func() {
					if u := strings.TrimSpace(m.addr[card.ID]); u != "" {
						act(map[string]any{"kind": "navigate", "url": u})
					}
				})
			p6WsButton(c, k, "GO", strings.TrimSpace(m.addr[card.ID]) == "", func() {
				act(map[string]any{"kind": "navigate", "url": strings.TrimSpace(m.addr[card.ID])})
			}).Height(26)
		})
	}
	ui.Box(c).Width(w).MinHeight(120).Radius(k.R(4)).Border(1, k.Hair2).Background(ui.RGB(255, 255, 255)).Clip().ObserveInput(func(ev ui.InputEvent) {
		// A press on the picture is where on the page it landed, 0..1 of the picture (MemberCards · pressAt).
		if !usable || ev.Kind != ui.InputPointerUp || ev.Button != 0 {
			return
		}
		iw, ih := w-2, (w-2)*float32(th.h)/float32(max(1, th.w))
		if iw <= 0 || ih <= 0 {
			return
		}
		x := min(1, max(0, float64(ev.X)/float64(iw)))
		y := min(1, max(0, float64(ev.Y)/float64(ih)))
		act(map[string]any{"kind": "click", "x": x, "y": y})
	}).Children(func() {
		if th.pic != nil && !closed && th.w > 0 {
			ui.Image(c, th.pic).Size(w-2, (w-2)*float32(th.h)/float32(th.w)).Label(card.Name + ": " + shownOr(card.Title, card.URL))
			return
		}
		words := "Waiting for a picture…"
		if closed {
			words = "No live picture: this room is closed."
		}
		p1BodyLift(ui.Text(c, words).Font(Sans).FontSize(12).FixedLineHeight(16.8).TextColor(k.InkSoft), 12, 16.8).Margin(12, 0, 0, 0)
	})
	if usable {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			imeTextInputBase(c.Key("room-type-"+card.ID), p6Text(m.typed, card.ID)).Label("Type into "+card.Name).Placeholder("Type into the page…").
				Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(3)).Padding(6, 8).Height(26).Grow(1)
			p6WsButton(c, k, "TYPE", m.typed[card.ID] == "", func() {
				act(map[string]any{"kind": "type", "text": m.typed[card.ID]})
				m.typed[card.ID] = ""
			}).Height(26)
			p6WsButton(c, k, "↵", false, func() { act(map[string]any{"kind": "key", "key": "Enter"}) }).Height(26)
			p6WsButton(c, k, "⌫", false, func() { act(map[string]any{"kind": "key", "key": "Backspace"}) }).Height(26)
		})
	}
	who := p7RoomCopy.BrowserViewOnly(shownOr(card.Creator, owner))
	if card.Operable {
		who = p7RoomCopy.BrowserYours
	}
	p1BodyLift(ui.Text(c, who).Font(Sans).FontSize(12).FixedLineHeight(16.8).TextColor(k.InkSoft), 12, 16.8)
	if said := m.browseSaid[card.ID]; said != "" {
		p1BodyLift(ui.Text(c, p7ChatErrorSentence(said, owner)).Font(Sans).FontSize(12).FixedLineHeight(16.8).TextColor(k.legible(p1Danger)), 12, 16.8)
	}
}

func (s *Store) p6NoteAbout(card source.MemberCard, closed bool) string {
	lines := "lines"
	if card.Lines == 1 {
		lines = "line"
	}
	about := "note · " + itoa(card.Lines) + " " + lines
	author := ""
	if card.Author != nil {
		author = *card.Author
	}
	if n := s.p6.member.notes[card.ID]; n != nil && n.author != "" {
		author = n.author
	}
	if author != "" {
		about += " · by @" + author
	}
	if closed {
		about += " · read only"
	}
	return about
}

// p6NoteCard is MemberNoteCard: read, and written while the room is open (SAVE replaces it whole).
func (s *Store) p6NoteCard(c *ui.Context, k Ink, deviceID, owner string, card source.MemberCard, w float32, closed bool) {
	m := &s.p6.member
	if m.notes == nil {
		m.notes = map[string]*p6Note{}
	}
	n := m.notes[card.ID]
	if n == nil {
		n = &p6Note{}
		m.notes[card.ID] = n
		s.p6CardCall("chat:card-note", []any{deviceID, card.ID}, func(a p6CardAnswer) {
			var v struct{ Content string }
			if !a.OK || json.Unmarshal(a.Value, &v) != nil {
				n.said = shownOr(a.Error, "failed")
				return
			}
			n.read, n.content, n.draft = true, v.Content, v.Content
		})
	}
	text := func(t string) ui.Element {
		return ui.Text(c, t).Font(Mono).FontSize(12).LineHeight(1.5).TextColor(k.Ink).Wrap().Width(w - 18)
	}
	if closed {
		ui.Box(c).Width(w).MinHeight(60).Padding(8).Radius(k.R(4)).Border(1, k.Hair2).Children(func() {
			if n.read {
				text(n.content)
			} else {
				text("Reading the note…")
			}
		})
	} else {
		ui.Column(c).Width(w).Gap(6).AlignItems(ui.End).Children(func() {
			imeTextAreaBase(c.Key("room-note-"+card.ID), &n.draft).Label(card.Name+", words").Placeholder("Write here…").PlaceholderColor(k.Muted).
				Font(Mono).FontSize(12).LineHeight(1.5).TextColor(k.Ink).Padding(8).Border(1, k.Hair2).Radius(k.R(4)).Size(w, 120).Disabled(!n.read)
			p6WsButton(c, k, "SAVE", n.busy || !n.read || n.draft == n.content, func() {
				n.busy, n.said = true, ""
				draft := n.draft
				s.p6CardCall("chat:card-note-write", []any{deviceID, card.ID, draft}, func(a p6CardAnswer) {
					n.busy = false
					var v struct {
						Content string
						Author  *string
					}
					if !a.OK || json.Unmarshal(a.Value, &v) != nil {
						n.said = shownOr(a.Error, "failed")
						return
					}
					n.content, n.draft = v.Content, v.Content
					if v.Author != nil {
						n.author = *v.Author
					}
				})
			}).Height(26)
		})
	}
	if n.said != "" {
		p1BodyLift(ui.Text(c, p7ChatErrorSentence(n.said, owner)).Font(Sans).FontSize(12).FixedLineHeight(16.8).TextColor(k.legible(p1Danger)), 12, 16.8)
	}
}
