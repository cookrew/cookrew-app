package app

import (
	"regexp"
	"sort"
	"strings"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// A SHARED CARD'S CHAT AS ONE TIMELINE (shared/room-chat.ts · roomTimeline and
// its friends, shared/room.ts · roomPromptLine, room-chat/room-rows.ts ·
// roomRowsOf), checked against the TypeScript (p7_room_oracle_test.go). The
// transcript (P4) asks p7RoomRowsOf for each row's room lines and facts.

// A room's ask carries the people's lines and nothing else (owner 2026-12-16): no head
// names it the room's. A turn is the room's by its `room` mark (the room message ids
// its prompt carried), never by its text.
const p7RoomPromptLineMax = 2000

var (
	p7RoomNewline = regexp.MustCompile(`\r\n|\r|\n`)
	p7RoomControl = regexp.MustCompile("[\u0000-\u001f\u007f-\u009f]")
)

// p7RoomPromptLine is roomPromptLine: one member's line as a room prompt carries it,
// "name: words", the group chat's own shape (room_chat.go · chatLinesOf reads it back).
func p7RoomPromptLine(username, text string) string {
	flat := jsTrim(p7RoomControl.ReplaceAllString(p7RoomNewline.ReplaceAllString(text, " / "), ""))
	if u := utf16.Encode([]rune(flat)); len(u) > p7RoomPromptLineMax {
		flat = string(utf16.Decode(u[:p7RoomPromptLineMax])) + "…"
	}
	return username + ": " + jsTrim(flat)
}

// p7MemberMaySee is memberMaySee: the agent, the browsers and the notes; never a terminal.
func p7MemberMaySee(kind string) bool { return kind == "agent" || kind == "browser" || kind == "note" }

// p7MemberCardKind is memberCardKind: the room's agent is a member's `agent`, any other terminal stays one.
func p7MemberCardKind(kind, id, roomCardID string) string {
	if kind == "terminal" {
		if roomCardID != "" && id == roomCardID {
			return "agent"
		}
		return "terminal"
	}
	return kind
}

// p7TimelineTurn is TimelineTurn: Room is its `room` mark, the room message ids its prompt carried.
type p7TimelineTurn struct {
	Identity   int     `json:"identity"`
	StartedAt  float64 `json:"startedAt"`
	PromptHead string  `json:"promptHead"`
	Author     *string `json:"author,omitempty"`
	Room       []int64 `json:"room,omitempty"`
}

// p7TurnRoomFacts is TurnRoomFacts: Said is the room's messages its prompt carried and
// loaded here, one bubble each; Lines how many lines its prompt carries.
type p7TurnRoomFacts struct {
	Tag      string               `json:"tag"`
	Trigger  *source.RoomMessage  `json:"trigger"`
	FromRoom bool                 `json:"fromRoom"`
	Said     []source.RoomMessage `json:"said"`
	Lines    int                  `json:"lines"`
}

// p7RoomBubble is RoomBubble: one bubble of a room turn's prompt; ID nil when read from its line.
type p7RoomBubble struct {
	ID       *int64 `json:"id"`
	Username string `json:"username"`
	Text     string `json:"text"`
}

// p7RoomTimelineOf is RoomTimeline.
type p7RoomTimelineOf struct {
	Before []source.RoomMessage
	After  map[int][]source.RoomMessage
	Turns  map[int]p7TurnRoomFacts
}

// p7AgentNotices are room-agent.ts' own notices: no turn holds them, so they stay lines.
var p7AgentNotices = map[string]bool{"The agent is busy; try again in a moment": true, "The agent could not answer just now.": true}

func p7OrderedTurns(turns []p7TimelineTurn) []p7TimelineTurn {
	ordered := append([]p7TimelineTurn(nil), turns...)
	sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Identity < ordered[j].Identity })
	return ordered
}

// p7RoomTimeline is roomTimeline: turns and room lines, oldest first (see room-chat.ts for the rules).
func p7RoomTimeline(turns []p7TimelineTurn, messages []source.RoomMessage, owner string, transcript bool) p7RoomTimelineOf {
	ordered := p7OrderedTurns(turns)
	used := map[int64]bool{}
	facts := map[int]p7TurnRoomFacts{}
	byID := map[int64]source.RoomMessage{}
	for _, one := range messages {
		byID[one.ID] = one
	}
	for _, turn := range ordered {
		fromRoom := len(turn.Room) > 0
		var ids []int64
		if fromRoom {
			ids = turn.Room
		}
		// The messages it carried, by id, each once: a person's, never the agent's.
		said := []source.RoomMessage{}
		for _, id := range ids {
			one, ok := byID[id]
			if !ok || one.Author.Role == "agent" || used[id] {
				continue
			}
			used[id] = true
			said = append(said, one)
		}
		var trigger *source.RoomMessage
		if n := len(said); n > 0 && said[n-1].ID == ids[len(ids)-1] {
			t := said[n-1]
			trigger = &t
		}
		who := owner
		if turn.Author != nil {
			who = *turn.Author
		} else if trigger != nil {
			who = trigger.Author.Username
		}
		tag := "@" + who
		if who != owner {
			tag += " asked"
		}
		facts[turn.Identity] = p7TurnRoomFacts{Tag: tag, Trigger: trigger, FromRoom: fromRoom, Said: said, Lines: len(ids)}
	}
	out := p7RoomTimelineOf{Before: []source.RoomMessage{}, After: map[int][]source.RoomMessage{}, Turns: facts}
	for _, one := range messages {
		if used[one.ID] {
			continue
		}
		if one.Author.Role == "agent" && transcript && !p7AgentNotices[one.Text] {
			continue
		}
		var host *p7TimelineTurn
		for i := range ordered {
			if ordered[i].StartedAt <= one.At {
				host = &ordered[i]
			} else {
				break
			}
		}
		if host == nil {
			out.Before = append(out.Before, one)
		} else {
			out.After[host.Identity] = append(out.After[host.Identity], one)
		}
	}
	return out
}

// p7TimelineEntry is TimelineEntry: a turn (Facts set) or a line (Message set).
type p7TimelineEntry struct {
	Kind     string              `json:"kind"`
	Identity *int                `json:"identity,omitempty"`
	At       float64             `json:"at"`
	Facts    *p7TurnRoomFacts    `json:"facts,omitempty"`
	Message  *source.RoomMessage `json:"message,omitempty"`
}

// p7TimelineEntries is timelineEntries: the timeline as one list, oldest first.
func p7TimelineEntries(turns []p7TimelineTurn, tl p7RoomTimelineOf) []p7TimelineEntry {
	entries := []p7TimelineEntry{}
	line := func(m source.RoomMessage) {
		entries = append(entries, p7TimelineEntry{Kind: "line", At: m.At, Message: &m})
	}
	for _, m := range tl.Before {
		line(m)
	}
	for _, turn := range p7OrderedTurns(turns) {
		if f, ok := tl.Turns[turn.Identity]; ok {
			id := turn.Identity
			entries = append(entries, p7TimelineEntry{Kind: "turn", Identity: &id, At: turn.StartedAt, Facts: &f})
		}
		for _, m := range tl.After[turn.Identity] {
			line(m)
		}
	}
	return entries
}

// p7RoomNames is roomNames: the owner first, then everyone who spoke in the room, once; never the agent.
func p7RoomNames(messages []source.RoomMessage, owner string) []string {
	out := []string{}
	seen := map[string]bool{}
	add := func(n string) {
		if n != "" && !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	add(owner)
	for _, one := range messages {
		if one.Author.Role != "agent" {
			add(one.Author.Username)
		}
	}
	return out
}

// p7RoomBubbles is roomBubbles: a room turn's prompt as its bubbles, the room's messages it
// carried; those not loaded here, its prompt's last lines split by the group chat's splitter
// (chatLinesMin) on the room's names, one bubble when it cannot. nil for a turn the room did not ask for.
func p7RoomBubbles(prompt string, facts *p7TurnRoomFacts, names []string) []p7RoomBubble {
	if facts == nil || !facts.FromRoom || facts.Lines == 0 {
		return nil
	}
	out := []p7RoomBubble{}
	if len(facts.Said) == facts.Lines {
		for _, one := range facts.Said {
			id := one.ID
			out = append(out, p7RoomBubble{ID: &id, Username: one.Author.Username, Text: one.Text})
		}
		return out
	}
	lines := strings.Split(prompt, "\n")
	if len(lines) > facts.Lines {
		lines = lines[len(lines)-facts.Lines:]
	}
	tail := strings.Join(lines, "\n")
	split := chatLinesMin(tail, names, 1)
	if split == nil {
		return append(out, p7RoomBubble{Text: tail})
	}
	for _, l := range split {
		out = append(out, p7RoomBubble{Username: l.name, Text: l.text})
	}
	return out
}

// p7ShownRoomPrompt is shownRoomPrompt: the line that asked, or a room turn's last message; any other prompt as it is.
func p7ShownRoomPrompt(prompt string, facts *p7TurnRoomFacts, names []string) string {
	if facts != nil && facts.Trigger != nil {
		return facts.Trigger.Text
	}
	if b := p7RoomBubbles(prompt, facts, names); len(b) > 0 {
		return b[len(b)-1].Text
	}
	return prompt
}

// p7RowRoom is TranscriptRow.tsx · RowRoom: who asked for a turn, the lines after it, and
// who a room turn's prompt lines may name.
type p7RowRoom struct {
	Facts *p7TurnRoomFacts     `json:"facts,omitempty"`
	Lines []source.RoomMessage `json:"lines"`
	Names []string             `json:"names"`
}

// p7RoomRowsOf is room-rows.ts · roomRowsOf: a shared card's room on its
// transcript's rows, by ordinal, from the stream's index (every position's
// start and its marks' author and room), and the lines said before the first.
func p7RoomRowsOf(index []StreamCheckpoint, messages []source.RoomMessage, owner string) (map[int]p7RowRoom, []source.RoomMessage) {
	turns := make([]p7TimelineTurn, 0, len(index))
	for _, e := range index {
		t := p7TimelineTurn{Identity: e.Ordinal, StartedAt: e.StartedAt, PromptHead: e.PromptHead}
		if e.Marks != nil {
			t.Author = e.Marks.Author
			t.Room = e.Marks.Room
		}
		turns = append(turns, t)
	}
	tl := p7RoomTimeline(turns, messages, owner, true)
	rows := make(map[int]p7RowRoom, len(turns))
	names := p7RoomNames(messages, owner)
	for _, turn := range turns {
		row := p7RowRoom{Lines: tl.After[turn.Identity], Names: names}
		if row.Lines == nil {
			row.Lines = []source.RoomMessage{}
		}
		if f, ok := tl.Turns[turn.Identity]; ok {
			row.Facts = &f
		}
		rows[turn.Identity] = row
	}
	return rows, tl.Before
}
