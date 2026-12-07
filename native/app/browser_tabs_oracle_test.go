package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// typedAddress is what a person types into a card's address bar, from the
// pieces addresses are made of, now and then with a mistake in it.
func typedAddress(r *rand.Rand) string {
	pick := func(xs ...string) string { return xs[r.IntN(len(xs))] }
	if r.IntN(6) == 0 {
		return pick("hello world", "what is go", "github", "c++ tutorial", "  ", "", "日本語の検索", "a:b", "mailto:me@example.com",
			"javascript:alert(1)", "about:blank", "about:config", "file:///Users/me/notes.txt", "foo bar.com", "100%", "café crème",
			"why?", "#tag", "localhost", "LOCALHOST:5173/app", "ftp://files.example.com/x", "x.y", "a.b.c", "emoji 🍳 recipes")
	}
	scheme := pick("", "", "", "http://", "https://", "HTTPS://", "https:\\\\", "  https://")
	host := pick("example.com", "GitHub.com", "localhost", "127.0.0.1", "192.168.0.10", "[::1]", "[2001:db8::1]", "my-box.local",
		"sub.domain.co.uk", "münchen.de", "0.0.0.0", "10.0.0.256", "foo.bar.baz", "a-b.io", "01.02.03.004", "0x7f.1", "xn--mnchen-3ya.de",
		"exa_mple.com", "1.2.3", "EXAMPLE.ORG.")
	port := pick("", "", "", ":3000", ":80", ":443", ":8080", ":65536", ":0080")
	path := pick("", "", "/", "/path", "/a/b/../c", "/with space", "/ünï", "/q?x=1&y=2", "?q=hello world", "#frag", "/a?b#c d",
		"/{x}^`", "/%20already", "/./x/.", "/a\\b", "?it's", "/\"quoted\"", "/<tag>", "?", "#", "/a/%2e%2e/b")
	return scheme + host + port + path
}

type tabsCase struct {
	Op   string         `json:"op"`
	Text string         `json:"text"`
	Tab  map[string]any `json:"tab,omitempty"`
}

func TestBrowserAddressMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	// Node before 24 leaves '^' in a path unencoded where the renderer's URL
	// encodes it: that node is no oracle (CI runs this on Node 24, as the app's).
	if v, err := exec.Command("node", "-p", "process.versions.node.split('.')[0]").Output(); err != nil {
		t.Fatalf("node's version: %v", err)
	} else if major, _ := strconv.Atoi(strings.TrimSpace(string(v))); major < 24 {
		t.Skipf("node %s is older than 24: its URL is not the renderer's", strings.TrimSpace(string(v)))
	}
	r := rand.New(rand.NewPCG(11, 3))
	var cases []tabsCase
	for i := 0; i < 1800; i++ {
		text := typedAddress(r)
		switch i % 3 {
		case 0:
			cases = append(cases, tabsCase{Op: "resolve", Text: text})
		case 1:
			if got, ok := resolveAddress(text); ok && r.IntN(2) == 0 {
				text = got // what the bar stores, read back
			}
			cases = append(cases, tabsCase{Op: "url", Text: text})
		default:
			addr := text
			if got, ok := resolveAddress(text); ok && r.IntN(3) > 0 {
				addr = got
			}
			title := []string{"", "", "  ", "Example Domain", "example.com", "GitHub", " Spaced "}[r.IntN(7)]
			cases = append(cases, tabsCase{Op: "title", Tab: map[string]any{"id": "t", "url": addr, "title": title}})
		}
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/browser-tabs.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v: %s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<20)
	n, fails := 0, 0
	for i := 0; sc.Scan(); i++ {
		n++
		c := cases[i]
		var want, got any
		json.Unmarshal(sc.Bytes(), &want)
		switch c.Op {
		case "resolve":
			if s, ok := resolveAddress(c.Text); ok {
				got = s
			}
		case "url":
			if u, ok := parseWebURL(c.Text); ok {
				got = map[string]any{"href": u.href(), "host": u.host(), "pathname": u.path}
			}
		default:
			tab := CardTab{ID: "t", URL: c.Tab["url"].(string), Title: c.Tab["title"].(string)}
			var sub any
			if s := pageSubhead(tab); s != "" {
				sub = s
			}
			got = []any{pageHeading(tab), sub}
		}
		if !reflect.DeepEqual(got, want) {
			fails++
			if fails <= 15 {
				t.Errorf("%s %q: got %v want %v", c.Op, c.Text+strings.TrimSpace(func() string { b, _ := json.Marshal(c.Tab); return string(b) }()), got, want)
			}
		}
	}
	if n != len(cases) {
		t.Fatalf("oracle answered %d of %d", n, len(cases))
	}
	if fails > 0 {
		t.Fatalf("%d of %d differ", fails, n)
	}
}

func TestBrowserTabEdits(t *testing.T) {
	card := Card{ID: "b", Kind: "browser", URL: "https://a.com/"}
	if tabs := browserTabs(card); len(tabs) != 1 || tabs[0].ID != "b-tab-0" || tabs[0].URL != "https://a.com/" {
		t.Fatalf("legacy tabs %v", tabs)
	}
	if closeTabPatch(card, "b-tab-0") != nil {
		t.Fatal("the last tab closed")
	}
	p := addTabPatch(card, "n1")
	if tabs := p["tabs"].([]CardTab); len(tabs) != 2 || tabs[1].URL != "about:blank" || p["activeTabId"] != "n1" || p["url"] != "about:blank" {
		t.Fatalf("add %v", p)
	}
	card.Tabs, card.ActiveTabID, card.URL = p["tabs"].([]CardTab), "n1", "about:blank"
	// Closing the showing tab shows the one in its place, or the last.
	p = closeTabPatch(card, "n1")
	if p["activeTabId"] != "b-tab-0" || p["url"] != "https://a.com/" || len(p["tabs"].([]CardTab)) != 1 {
		t.Fatalf("close active %v", p)
	}
	p = closeTabPatch(card, "b-tab-0")
	if p["activeTabId"] != "n1" {
		t.Fatalf("close other %v", p)
	}
	if navigatePatch(card, "n1", "about:blank") != nil {
		t.Fatal("same address patched")
	}
	p = navigatePatch(card, "n1", "https://b.org/")
	if p["url"] != "https://b.org/" || p["tabs"].([]CardTab)[1].URL != "https://b.org/" {
		t.Fatalf("navigate %v", p)
	}
	if p = navigatePatch(card, "b-tab-0", "https://c.net/"); p["url"] != nil {
		t.Fatalf("a background tab moved the card's url: %v", p)
	}
}
