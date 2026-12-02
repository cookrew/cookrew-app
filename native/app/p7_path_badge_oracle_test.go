package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand"
	"os/exec"
	"testing"
)

// p7_path_badge.go against shared/path-badge.ts (parity/oracle/p7-path.mjs).
func TestP7PathBadgeOracle(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewSource(7))
	pick := func(xs ...string) string { return xs[r.Intn(len(xs))] }
	ids := []string{"0f3a9b2c7d", "abcdefgh", "dev-1234567", "short", "UPPERCASE1"}
	hosts := func() string {
		switch r.Intn(9) {
		case 0:
			return pick("192-168-2-40", "10-0-0-7", "100-101-2-3", "8-8-8-8", "fd7a-115c-a1e0--1", "fe80--1", "999-1-1-1", "2001-db8--5") + "." + pick(ids...) + "." + pick("d.cookrew.dev", "x.y", "cookrew.dev")
		case 1:
			return pick("api.cookrew.dev", "API.COOKREW.DEV", "relay.cookrew.dev")
		case 2:
			return pick("my-mac.ts.net", "100.64.0.1", "100.127.255.255", "100.128.0.1", "[fd7a:115c:a1e0::5]")
		case 3:
			return pick("localhost", "mac.local", "a.localhost", "127.0.0.1", "172.16.4.4", "172.32.0.1", "169.254.1.1", "192.168.1.1", "10.1.2.3")
		case 4:
			return pick("[::1]", "[fc00::1]", "[fe90::2]", "[fec0::1]", "[2001:db8::1]")
		case 5:
			return pick("example.com", "console.cookrew.dev", "8.8.8.8")
		case 6:
			return pick("256.1.1.1", "1.2.3", "01.02.03.004")
		default:
			return pick("192-168-0-9", "10-0-0-1") + "." + pick(ids...) + ".d.cookrew.dev"
		}
	}
	var cases []map[string]any
	for i := 0; i < 2500; i++ {
		c := map[string]any{"link": pick("live", "live", "live", "reconnecting", "failed")}
		switch r.Intn(10) {
		case 0:
			c["origin"] = pick("", "not a url", "file:///x", "about:blank")
		default:
			c["origin"] = pick("https://", "http://") + hosts() + pick("", ":8643", ":443")
		}
		if r.Intn(3) == 0 {
			c["registryOrigin"] = pick("https://api.cookrew.dev", "https://relay.cookrew.dev", "http://localhost:4000", "nope")
		}
		if r.Intn(3) == 0 {
			c["relayed"] = true
			if r.Intn(2) == 0 {
				c["plane"] = pick("LAN", "TAILNET", "STUN", "TURN", "RELAY")
			}
		}
		if r.Intn(5) == 0 {
			c["probing"] = true
		}
		if r.Intn(3) == 0 {
			c["held"] = pick("old-mac", "browser", "unproved", "unpaired", "sealing", "ice", "sealedOnly")
		}
		if r.Intn(2) == 0 {
			c["desktopName"] = pick("Studio Mac", "drej-mbp")
		}
		if r.Intn(2) == 0 {
			c["latencyMs"] = float64(r.Intn(400))
		}
		if r.Intn(4) == 0 {
			c["machinesUrl"] = "https://cookrew.dev/machines"
		}
		cases = append(cases, c)
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/p7-path.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v\n%s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<20)
	bad, i := 0, 0
	for sc.Scan() {
		var want struct {
			State, Word, Sentence string
			Pulsing               bool
			DesktopName           *string
			LatencyMs             *float64
			SwitchDesktopURL      *string `json:"switchDesktopUrl"`
		}
		json.Unmarshal(sc.Bytes(), &want)
		c := cases[i]
		i++
		str := func(k string) string { s, _ := c[k].(string); return s }
		var lat *float64
		if v, ok := c["latencyMs"].(float64); ok {
			lat = &v
		}
		relayed, _ := c["relayed"].(bool)
		probing, _ := c["probing"].(bool)
		got := p7PathBadgeView(p7PathInput{origin: str("origin"), link: str("link"), registryOrigin: str("registryOrigin"), machinesURL: str("machinesUrl"),
			desktopName: str("desktopName"), latencyMs: lat, probing: probing, relayed: relayed, plane: str("plane"), held: str("held")})
		eqp := func(a, b *string) bool { return (a == nil) == (b == nil) && (a == nil || *a == *b) }
		eqf := func(a, b *float64) bool { return (a == nil) == (b == nil) && (a == nil || *a == *b) }
		if got.state != want.State || got.word != want.Word || got.sentence != want.Sentence || got.pulsing != want.Pulsing ||
			!eqp(got.desktopName, want.DesktopName) || !eqp(got.switchURL, want.SwitchDesktopURL) || !eqf(got.latencyMs, want.LatencyMs) {
			if bad < 10 {
				t.Errorf("case %v:\n go %+v\n ts %+v", c, got, want)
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
