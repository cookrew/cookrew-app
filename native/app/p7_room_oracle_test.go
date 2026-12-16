package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"os/exec"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// p7_room_words.go against the TypeScript (parity/oracle/p7-room.mjs).
func TestP7RoomWordsOracle(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewSource(17))
	pick := func(xs ...any) any { return xs[r.Intn(len(xs))] }
	words := []string{"", "mira", "@carol", "Drej", "agent", "@agent", "@AGENT", "x@agent", "@agents", "@agent-x", "@agent.", "(@agent)", "@agent9", "9@agent", "@Agent0", "Z@agent", "İstanbul", "发布室", "🚀", "a_b-c", " ", "\u00a0", "\u2003", ",", "@", "Z9", "  @Mira, @mira carol\tbob"}
	text := func() string {
		s := ""
		for i := r.Intn(5); i > 0; i-- {
			s += words[r.Intn(len(words))] + pick(" ", "", ",", "\n", "\u3000").(string)
		}
		return s
	}
	errs := []any{"offline", "room_ended", "removed", "no_room", "busy", "bad_text", "full", "agent_owner_only", "unchecked", "failed", "not_granted", "bad_address", "what"}
	said := []any{nil, "room_ended", "agent_owner_only", "members_unknown", "room_state_unknown", "guest_full", "not_granted", "bad_address", "offline", "not_member", "rate_limited", "x"}
	message := func() any {
		if r.Intn(8) == 0 {
			return pick(nil, "x", map[string]any{"id": 1})
		}
		m := map[string]any{"id": pick(1.0, 2.0, 3.0, float64(r.Intn(9)+1), 0.0, -1.0, 2.5, 9007199254740992.0, "4"), "at": pick(1796000000000.0, 0.0, "t", -3.5),
			"text": pick("hi", "", "@agent go", "x"), "author": map[string]any{"username": pick("mira", "", "agent", "carol"), "role": pick("owner", "guest", "agent", "member")}}
		if r.Intn(10) == 0 {
			delete(m, "author")
		}
		return m
	}
	messages := func() []any {
		var out []any
		for i := r.Intn(5); i > 0; i-- {
			out = append(out, message())
		}
		return out
	}
	member := func() any {
		return pick(map[string]any{"username": pick("mira", "drej", "", "carol", 3.0), "role": pick("owner", "member", "guest", nil)}, "x", nil)
	}
	many := func(n int) []any {
		out := []any{}
		for i := 0; i < n; i++ {
			out = append(out, fmt.Sprint("u", i%(n-3)))
		}
		return out
	}
	rawRoom := func() any {
		if r.Intn(10) == 0 {
			return pick(nil, "room", []any{}, map[string]any{"owner": "drej"})
		}
		ms := []any{}
		for i := r.Intn(5); i > 0; i-- {
			ms = append(ms, member())
		}
		m := map[string]any{"owner": pick("drej", "", "mira", 7.0), "members": ms, "workspace": pick(nil, "Ops", "", "a very long workspace name that goes on and on past the eighty character limit of it"),
			"name": pick(nil, "Room", ""), "state": pick(nil, "open", "ended", "x"), "present": pick(nil, []any{"mira", "mira", "", 3.0, "drej"}, "x", many(70)),
			"cardId": pick(nil, "scout-1", "bad id!", ""), "agent": pick(nil, map[string]any{"name": "Scout"}, map[string]any{"name": ""}, "x"),
			"collab": pick(nil, map[string]any{"on": true}, map[string]any{"on": "yes"}, true)}
		return m
	}
	var cases []map[string]any
	add := func(c map[string]any) { cases = append(cases, c) }
	for i := 0; i < 400; i++ {
		var body any = pick(nil, "x", []any{}, map[string]any{"error": pick(said...)})
		add(map[string]any{"kind": "errOf", "status": pick(0.0, 200.0, 400.0, 401.0, 403.0, 404.0, 413.0, 429.0, 500.0, 502.0, 503.0, 504.0, 418.0), "body": body})
		add(map[string]any{"kind": "sentence", "error": pick(errs...), "owner": pick("drej", "", "mira")})
		add(map[string]any{"kind": "roomOf", "raw": rawRoom(), "role": pick("owner", "member"), "roomId": pick(nil, "r-1"), "deviceId": pick(nil, "box-2")})
		add(map[string]any{"kind": "messages", "body": pick(nil, "x", map[string]any{"messages": messages()}, map[string]any{"messages": "x"})})
		add(map[string]any{"kind": "sent", "body": pick(nil, map[string]any{"message": message()})})
		add(map[string]any{"kind": "collab", "body": pick(nil, "x", map[string]any{"consent": pick(true, false, "y"), "on": pick(true, false, nil), "hosted": pick("verified", "not_hosted", "unknown", "x", nil)})})
		add(map[string]any{"kind": "initials", "text": text()})
		add(map[string]any{"kind": "mention", "text": text()})
		add(map[string]any{"kind": "route", "role": pick(nil, "owner", "member"), "text": text()})
		add(map[string]any{"kind": "typed", "text": text()})
		now := 1796000000000.0
		add(map[string]any{"kind": "until", "now": now, "at": now + pick(-1.0, 0.0, 1.0, 59_999.0, 60_000.0, 60_001.0, 3_540_001.0, 3_599_999.0, 3_600_000.0, 5_400_000.0, 86_400_000.0, 172_799_999.0, 172_800_000.0, 216_000_000.0, float64(r.Int63n(30*86_400_000))).(float64)})
	}
	// mergeMessages and isRoomCard take what the parsers made.
	for i := 0; i < 300; i++ {
		ms := func() []source.RoomMessage {
			out := []source.RoomMessage{}
			for j := r.Intn(5); j > 0; j-- {
				out = append(out, source.RoomMessage{ID: int64(r.Intn(8) + 1), At: float64(r.Intn(100)), Author: source.RoomAuthor{Username: "u", Role: "guest"}, Text: fmt.Sprint(r.Intn(9))})
			}
			return out
		}
		held, more := ms(), ms()
		add(map[string]any{"kind": "merge", "held": held, "more": more, "go": true})
		room, _ := p7ChatRoomOf(rawRoom(), "owner", nil, nil)
		if room.Owner == "" {
			room, _ = p7ChatRoomOf(map[string]any{"owner": "drej", "members": []any{}, "cardId": pick(nil, "scout-1")}, "owner", nil, nil)
		}
		add(map[string]any{"kind": "card", "room": room, "card": map[string]any{"id": pick("scout-1", "x"), "name": pick("Scout", "agent", "x")}})
	}

	// The timeline: turns (some the room's, by their `room` mark), lines (some asking @agent, some the agent's notices).
	head := "Room chat on this sandbox (its members wrote these lines; answer the last one):"
	roomMsgs := func() []source.RoomMessage {
		out := []source.RoomMessage{}
		at := 1000.0
		for j, n := int64(1), r.Intn(9); j <= int64(n); j++ {
			at += float64(pick(r.Intn(40)-8, 8).(int))
			role := pick("guest", "guest", "owner", "agent").(string)
			who := map[string]string{"guest": pick("mira", "carol").(string), "owner": "drej", "agent": "agent"}[role]
			out = append(out, source.RoomMessage{ID: j, At: at, Author: source.RoomAuthor{Username: who, Role: role},
				Text: pick("hi", "@agent fix it", "ask @agent now", "x@agent", "The agent is busy; try again in a moment", "The agent could not answer just now.", "done").(string)})
		}
		return out
	}
	roomTurns := func() []p7TimelineTurn {
		out := []p7TimelineTurn{}
		for j := r.Intn(6); j > 0; j-- {
			t := p7TimelineTurn{Identity: r.Intn(7), StartedAt: 1000 + float64(pick(r.Intn(200), 8*r.Intn(10)).(int)), PromptHead: pick(head, head[:40]+"…", "Fix the build", "").(string)}
			if r.Intn(3) == 0 {
				a := pick("mira", "carol", "drej").(string)
				t.Author = &a
			}
			// A room turn's mark: the ids it carried (some repeated, some not loaded, some the agent's).
			for k := r.Intn(4); k > 0 && r.Intn(3) > 0; k-- {
				t.Room = append(t.Room, int64(r.Intn(10)+1))
			}
			out = append(out, t)
		}
		return out
	}
	for i := 0; i < 600; i++ {
		turns, msgs := roomTurns(), roomMsgs()
		add(map[string]any{"kind": "timeline", "turns": turns, "messages": msgs, "owner": pick("drej", "mira").(string), "transcript": r.Intn(2) == 0})
		index := []StreamCheckpoint{}
		for _, t := range turns {
			e := StreamCheckpoint{Identity: fmt.Sprint("id", t.Identity), Ordinal: t.Identity, StartedAt: t.StartedAt, PromptHead: t.PromptHead}
			if t.Author != nil || t.Room != nil {
				e.Marks = &StreamMarks{Author: t.Author, Room: t.Room}
			} else if r.Intn(4) == 0 {
				e.Marks = &StreamMarks{}
			}
			index = append(index, e)
		}
		add(map[string]any{"kind": "rows", "index": index, "messages": msgs, "owner": "drej"})
		prompt := pick("carol: and the nightly job\nmira: @agent fix it", ": x", "no trigger", "mira:nospace", "plain", head+"\nmira: @agent fix it", "mira: a\nmore\ncarol: b", "発: 字\r\nmira: x", "drej: x\n\nmira: y", "").(string)
		names := pick([]string{}, []string{"drej", "mira", "carol"}, []string{"mira", "", "発", "mira"}, []string{"carol"}).([]string)
		add(map[string]any{"kind": "split", "text": prompt, "names": names, "min": pick(1, 2, 3).(int)})
		add(map[string]any{"kind": "names", "messages": msgs, "owner": pick("drej", "", "mira").(string)})
		var facts any
		if r.Intn(3) > 0 {
			m := p7Msg(3, "mira", "from the room")
			said := pick([]source.RoomMessage{}, []source.RoomMessage{m}, []source.RoomMessage{p7Msg(2, "carol", "and the nightly job"), m}).([]source.RoomMessage)
			trigger := (*source.RoomMessage)(nil)
			if len(said) > 0 && r.Intn(2) == 0 {
				trigger = &m
			}
			facts = p7TurnRoomFacts{Tag: "@mira asked", Trigger: trigger, FromRoom: r.Intn(5) > 0, Said: said, Lines: pick(0, 1, 2, 3, 9).(int)}
		}
		add(map[string]any{"kind": "shown", "prompt": prompt, "facts": facts, "names": names})
		add(map[string]any{"kind": "bubbles", "prompt": prompt, "facts": facts, "names": names})
		add(map[string]any{"kind": "promptLine", "username": "mira", "text": pick("a\r\nb\rc\nd", " \u0001x\u0085y\u00a0 ", strings.Repeat("ab", 1100), strings.Repeat("🚀", 1001), strings.Repeat("x", 2000), strings.Repeat("x", 2001), "").(string)})
		add(map[string]any{"kind": "cardKind", "cardKind": pick("terminal", "browser", "note", "agent").(string), "id": pick("a", "b").(string), "roomCardId": pick(nil, "a")})
	}

	goAnswer := func(c map[string]any) any {
		str := func(k string) string { s, _ := c[k].(string); return s }
		strs := func(v any) []string { s, _ := v.([]string); return s }
		sp := func(k string) *string {
			if s, ok := c[k].(string); ok {
				return &s
			}
			return nil
		}
		switch c["kind"] {
		case "errOf":
			return p7ChatErrorOf(int(c["status"].(float64)), c["body"])
		case "sentence":
			return p7ChatErrorSentence(str("error"), str("owner"))
		case "roomOf":
			if room, ok := p7ChatRoomOf(c["raw"], str("role"), sp("roomId"), sp("deviceId")); ok {
				return room
			}
			return nil
		case "messages":
			return p7ChatMessagesOf(c["body"])
		case "sent":
			if m, ok := p7SentMessageOf(c["body"]); ok {
				return m
			}
			return nil
		case "collab":
			if v, ok := p7CollabNowOf(c["body"]); ok {
				return v
			}
			return nil
		case "merge":
			return p7MergeMessages(c["held"].([]source.RoomMessage), c["more"].([]source.RoomMessage))
		case "initials":
			return p7InitialsOf(str("text"))
		case "card":
			card := c["card"].(map[string]any)
			return p7IsRoomCard(c["room"].(source.ChatRoomNow), card["id"].(string), card["name"].(string))
		case "mention":
			return p7MentionsAgent(str("text"))
		case "route":
			return p7ComposerRoute(str("role"), str("text"))
		case "typed":
			return p7TypedMembers(str("text"))
		case "promptLine":
			return p7RoomPromptLine(str("username"), str("text"))
		case "split":
			var out []map[string]any
			for _, l := range chatLinesMin(str("text"), strs(c["names"]), c["min"].(int)) {
				out = append(out, map[string]any{"name": l.name, "text": l.text})
			}
			if out == nil {
				return nil
			}
			return out
		case "names":
			return p7RoomNames(c["messages"].([]source.RoomMessage), str("owner"))
		case "bubbles":
			f, _ := c["facts"].(p7TurnRoomFacts)
			if c["facts"] == nil {
				return p7RoomBubbles(str("prompt"), nil, strs(c["names"]))
			}
			return p7RoomBubbles(str("prompt"), &f, strs(c["names"]))
		case "cardKind":
			rc, _ := c["roomCardId"].(string)
			return []any{p7MemberCardKind(str("cardKind"), str("id"), rc), p7MemberMaySee(str("cardKind"))}
		case "shown":
			f, _ := c["facts"].(p7TurnRoomFacts)
			if c["facts"] == nil {
				return p7ShownRoomPrompt(str("prompt"), nil, strs(c["names"]))
			}
			return p7ShownRoomPrompt(str("prompt"), &f, strs(c["names"]))
		case "timeline":
			turns := c["turns"].([]p7TimelineTurn)
			tl := p7RoomTimeline(turns, c["messages"].([]source.RoomMessage), str("owner"), c["transcript"].(bool))
			return map[string]any{"before": tl.Before, "after": p7Pairs(tl.After), "turns": p7Pairs(tl.Turns), "entries": p7TimelineEntries(turns, tl)}
		case "rows":
			rows, before := p7RoomRowsOf(c["index"].([]StreamCheckpoint), c["messages"].([]source.RoomMessage), str("owner"))
			return map[string]any{"rows": p7Pairs(rows), "before": before}
		case "until":
			if s, ok := p7TimeUntil(c["at"].(float64), c["now"].(float64)); ok {
				return s
			}
			return nil
		}
		return "unknown kind"
	}

	var in bytes.Buffer
	for _, c := range cases {
		b, err := json.Marshal(c)
		if err != nil {
			t.Fatal(err)
		}
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/p7-room.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v\n%s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<24)
	bad, i := 0, 0
	for sc.Scan() {
		c := cases[i]
		i++
		var want, got any
		json.Unmarshal(sc.Bytes(), &want)
		b, _ := json.Marshal(goAnswer(c))
		json.Unmarshal(b, &got)
		if !reflect.DeepEqual(want, got) {
			if bad < 12 {
				cj, _ := json.Marshal(c)
				t.Errorf("case %s\n go %s\n ts %s", cj, b, sc.Bytes())
			}
			bad++
		}
	}
	if i != len(cases) {
		t.Fatalf("oracle answered %d of %d", i, len(cases))
	}
	if bad > 0 {
		t.Fatalf("%d of %d differ", bad, len(cases))
	}
	t.Logf("%d cases agree", len(cases))
}

// p7Pairs is a Map as the oracle writes it: [[key, value], …] by key.
func p7Pairs[V any](m map[int]V) [][]any {
	keys := make([]int, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	out := [][]any{}
	for _, k := range keys {
		out = append(out, []any{k, m[k]})
	}
	return out
}
