package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"os/exec"
	"reflect"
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

	goAnswer := func(c map[string]any) any {
		str := func(k string) string { s, _ := c[k].(string); return s }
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
