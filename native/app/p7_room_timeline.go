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

// p7RoomPromptHead is ROOM_PROMPT_HEAD: a room turn's prompt starts so.
const (
	p7RoomPromptHead    = "Room chat on this sandbox (its members wrote these lines; answer the last one):"
	p7RoomPromptLineMax = 2000
)

var (
	p7RoomNewline = regexp.MustCompile(`\r\n|\r|\n`)
	p7RoomControl = regexp.MustCompile("[\u0000-\u001f\u007f-\u009f]")
)

// p7RoomPromptLine is roomPromptLine: one member's line as a room prompt carries it.
func p7RoomPromptLine(username, text string) string {
	flat := jsTrim(p7RoomControl.ReplaceAllString(p7RoomNewline.ReplaceAllString(text, " / "), ""))
	if u := utf16.Encode([]rune(flat)); len(u) > p7RoomPromptLineMax {
		flat = string(utf16.Decode(u[:p7RoomPromptLineMax])) + "…"
	}
	return "[@" + username + "] " + flat
}

// p7IsRoomPrompt is isRoomPrompt.
func p7IsRoomPrompt(prompt string) bool { return strings.HasPrefix(prompt, p7RoomPromptHead) }

// p7RoomPromptTrigger is roomPromptTrigger: `[@user] words` out of a room
// prompt's last line; false when it is not one.
func p7RoomPromptTrigger(prompt string) (username, text string, ok bool) {
	if !p7IsRoomPrompt(prompt) {
		return "", "", false
	}
	last := prompt[strings.LastIndex(prompt, "\n")+1:]
	if !strings.HasPrefix(last, "[@") {
		return "", "", false
	}
	rest := last[2:]
	end := strings.IndexByte(rest, ']')
	// /^\[@([^\]]{1,64})\] ([\s\S]*)$/: the name runs to the first ']', 1..64 UTF-16 units, then a space.
	if end < 1 || jsLen(rest[:end]) > 64 || !strings.HasPrefix(rest[end+1:], " ") {
		return "", "", false
	}
	return rest[:end], rest[end+2:], true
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

// p7TimelineTurn is TimelineTurn.
type p7TimelineTurn struct {
	Identity   int     `json:"identity"`
	StartedAt  float64 `json:"startedAt"`
	PromptHead string  `json:"promptHead"`
	Author     *string `json:"author,omitempty"`
}

// p7TurnRoomFacts is TurnRoomFacts.
type p7TurnRoomFacts struct {
	Tag      string              `json:"tag"`
	Trigger  *source.RoomMessage `json:"trigger"`
	FromRoom bool                `json:"fromRoom"`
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
	for _, turn := range ordered {
		fromRoom := strings.HasPrefix(turn.PromptHead, p7RoomPromptHead[:40])
		var author *string
		if turn.Author != nil {
			author = turn.Author
		} else if !fromRoom {
			o := owner
			author = &o
		}
		var trigger *source.RoomMessage
		if fromRoom {
			for i := range messages {
				one := messages[i]
				if one.At > turn.StartedAt {
					break
				}
				if used[one.ID] || one.Author.Role == "agent" || !p7MentionsAgent(one.Text) {
					continue
				}
				if author != nil && one.Author.Username != *author {
					continue
				}
				trigger = &one
			}
			if trigger != nil {
				used[trigger.ID] = true
			}
		}
		who := owner
		if author != nil {
			who = *author
		} else if trigger != nil {
			who = trigger.Author.Username
		}
		tag := "@" + who
		if who != owner {
			tag += " asked"
		}
		facts[turn.Identity] = p7TurnRoomFacts{Tag: tag, Trigger: trigger, FromRoom: fromRoom}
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

// p7ShownRoomPrompt is shownRoomPrompt: the line that asked, or the prompt's own last line.
func p7ShownRoomPrompt(prompt string, facts *p7TurnRoomFacts) string {
	if facts != nil && facts.Trigger != nil {
		return facts.Trigger.Text
	}
	if !p7IsRoomPrompt(prompt) {
		return prompt
	}
	if _, text, ok := p7RoomPromptTrigger(prompt); ok {
		return text
	}
	return prompt
}

// p7RowRoom is TranscriptRow.tsx · RowRoom: who asked for a turn, and the lines after it.
type p7RowRoom struct {
	Facts *p7TurnRoomFacts     `json:"facts,omitempty"`
	Lines []source.RoomMessage `json:"lines"`
}

// p7RoomRowsOf is room-rows.ts · roomRowsOf: a shared card's room on its
// transcript's rows, by ordinal, from the stream's index (every position's
// start and its marks' author), and the lines said before the first.
func p7RoomRowsOf(index []StreamCheckpoint, messages []source.RoomMessage, owner string) (map[int]p7RowRoom, []source.RoomMessage) {
	turns := make([]p7TimelineTurn, 0, len(index))
	for _, e := range index {
		t := p7TimelineTurn{Identity: e.Ordinal, StartedAt: e.StartedAt, PromptHead: e.PromptHead}
		if e.Marks != nil && e.Marks.Author != nil {
			t.Author = e.Marks.Author
		}
		turns = append(turns, t)
	}
	tl := p7RoomTimeline(turns, messages, owner, true)
	rows := make(map[int]p7RowRoom, len(turns))
	for _, turn := range turns {
		row := p7RowRoom{Lines: tl.After[turn.Identity]}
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
