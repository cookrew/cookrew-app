package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand"
	"os/exec"
	"strings"
	"testing"
)

// TestP4RoomViewsOracle holds p4RoomViews (the console's selected sandbox) to
// shared/rooms.ts · parseRoomViews over random /v2/me/rooms bodies: good
// rooms, and each field broken one way or another (types, lengths in UTF-16
// units, states and roles, counts, list sizes).
func TestP4RoomViewsOracle(t *testing.T) {
	r := rand.New(rand.NewSource(41))
	str := func(n int) string {
		alpha := []string{"a", "Z", "9", "-", "中", "İ", "🙂", " "}
		var b strings.Builder
		for i := 0; i < n; i++ {
			b.WriteString(alpha[r.Intn(len(alpha))])
		}
		return b.String()
	}
	pick := func(xs ...any) any { return xs[r.Intn(len(xs))] }
	field := func(max int) any {
		// At the limit and one past it, counted in UTF-16 units as JS counts them.
		return pick(str(1+r.Intn(8)), str(max), str(max+1), "", 3, nil, true, []any{"x"},
			strings.Repeat("a", max), strings.Repeat("a", max+1), strings.Repeat("🙂", max/2), strings.Repeat("🙂", max/2)+"a",
			strings.Repeat("a", 70))
	}
	room := func() map[string]any {
		members := []any{}
		for i, n := 0, r.Intn(4); i < n; i++ {
			members = append(members, map[string]any{"username": pick(str(5), str(64), str(65), "", 7), "role": pick("owner", "member", "member", "guest", nil)})
		}
		if r.Intn(25) == 0 {
			for i := 0; i < 65; i++ {
				members = append(members, map[string]any{"username": "m", "role": "member"})
			}
		}
		o := map[string]any{"id": "r1", "deviceId": "dev-" + str(4), "account": "mira", "workspace": "main", "owner": "mira",
			"members": members, "state": pick("open", "ended"), "createdAt": 1764590000000.0, "endsAt": 1764676400000.0, "lastMessageAt": 0.0}
		if r.Intn(2) == 0 {
			switch k := pick("id", "deviceId", "account", "workspace", "owner", "state", "createdAt", "endsAt", "lastMessageAt", "members").(string); k {
			case "workspace":
				o[k] = field(80)
			case "state":
				o[k] = pick("closed", "", nil, "OPEN")
			case "createdAt", "endsAt", "lastMessageAt":
				o[k] = pick(-1.0, 0.5, "1", nil, 1e300)
			case "members":
				o[k] = pick(nil, "x", map[string]any{})
			default:
				o[k] = field(64)
			}
		}
		if r.Intn(10) == 0 {
			delete(o, pick("id", "owner", "endsAt", "members").(string))
		}
		return o
	}
	var bodies [][]byte
	for i := 0; i < 1500; i++ {
		var body any
		switch r.Intn(12) {
		case 0:
			body = pick(nil, "rooms", []any{}, map[string]any{"rooms": "x"}, map[string]any{})
		case 1:
			list := []any{}
			for j := 0; j < 201; j++ {
				list = append(list, room())
			}
			body = map[string]any{"rooms": list}
		default:
			list := []any{}
			for j, n := 0, r.Intn(4); j < n; j++ {
				list = append(list, room())
			}
			body = map[string]any{"rooms": list}
		}
		b, _ := json.Marshal(body)
		bodies = append(bodies, b)
	}
	var in bytes.Buffer
	for _, b := range bodies {
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/p4-rooms.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v\n%s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<26)
	bad, found := 0, 0
	for i := 0; sc.Scan(); i++ {
		var want any
		json.Unmarshal(sc.Bytes(), &want)
		var got any
		if rooms, ok := p4RoomViews(bodies[i]); ok {
			list := []any{}
			for _, rv := range rooms {
				members := []any{}
				for _, m := range rv.Members {
					members = append(members, map[string]any{"username": m.Username, "role": m.Role})
				}
				list = append(list, map[string]any{"id": rv.ID, "deviceId": rv.DeviceID, "account": rv.Account, "workspace": rv.Workspace, "owner": rv.Owner,
					"members": members, "state": rv.State, "createdAt": rv.CreatedAt, "endsAt": rv.EndsAt, "lastMessageAt": rv.LastMessageAt})
			}
			got = list
			found++
		}
		g, _ := json.Marshal(got)
		w, _ := json.Marshal(want)
		if !bytes.Equal(g, w) {
			if bad++; bad <= 5 {
				t.Errorf("body %s\n got %s\n TS  %s", bodies[i], g, w)
			}
		}
	}
	if found < 200 {
		t.Errorf("only %d bodies parsed: the cases are too broken to test the good path", found)
	}
	t.Logf("%d bodies, %d parsed, %d differ", len(bodies), found, bad)
}
