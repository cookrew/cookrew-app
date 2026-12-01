package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

type siteCase struct {
	Card   map[string]any `json:"card,omitempty"`
	Query  string         `json:"query"`
	Decode *string        `json:"decode,omitempty"`
}

func partsJSON(parts []markPart) []any {
	out := []any{}
	for _, p := range parts {
		out = append(out, map[string]any{"text": p.text, "mark": p.mark})
	}
	return out
}

func TestSiteLinesMatchRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(2, 8))
	pick := func(xs ...string) string { return xs[r.IntN(len(xs))] }
	urls := []string{"https://example.com/", "https://docs.example.com/guide/start?x=1", "http://localhost:5173/app", "about:blank",
		"https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC", "https://x.io/a%2Fb%3Fc", "https://bad.io/%E6%97", "https://bad.io/%zz",
		"https://GitHub.com/Cookrew/App/pull/42", "https://search.io/?q=%20release%20notes", "https://emoji.io/%F0%9F%8D%B3"}
	titles := []string{"", "Example Domain", "Getting Started — Docs", "日本 - Wikipedia", "Pull Request #42 · Cookrew/App", "Release notes", "🍳 Recipes"}
	var cases []siteCase
	for i := 0; i < 1200; i++ {
		if i%4 == 3 {
			d := urls[r.IntN(len(urls))]
			if r.IntN(2) == 0 {
				d = pick("%", "%4", "%41%42", "a%3Bb", "%C3%A9", "%C3", "%ED%A0%80", "%E2%82%AC%2F", "%e2%82%ac") + d
			}
			cases = append(cases, siteCase{Decode: &d})
			continue
		}
		id := "b" + string(rune('0'+r.IntN(9)))
		card := map[string]any{"id": id, "name": "Docs", "url": urls[r.IntN(len(urls))]}
		var tabs []any
		for k := r.IntN(6); k > 0; k-- {
			tabs = append(tabs, map[string]any{"id": id + "-t" + string(rune('a'+k)), "url": urls[r.IntN(len(urls))], "title": titles[r.IntN(len(titles))]})
		}
		if len(tabs) > 0 {
			card["tabs"] = tabs
			if r.IntN(3) > 0 {
				card["activeTabId"] = tabs[r.IntN(len(tabs))].(map[string]any)["id"]
			}
		}
		q := strings.Join([]string{pick("", "doc", "DOCS", "example", "日本"), pick("", "release", "42", "pull", "ex", "e"), pick("", "", "  start ", "🍳")}, " ")
		cases = append(cases, siteCase{Card: card, Query: q})
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/site-lines.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v: %s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<20)
	n, marks := 0, 0
	for i := 0; sc.Scan(); i++ {
		n++
		c := cases[i]
		var want, got any
		json.Unmarshal(sc.Bytes(), &want)
		if c.Decode != nil {
			got = readableURL(*c.Decode)
		} else {
			raw, _ := json.Marshal(c.Card)
			var card Card
			json.Unmarshal(raw, &card)
			lines, hidden := siteLines(card, c.Query, sitesShown)
			ls := []any{}
			for _, l := range lines {
				ls = append(ls, map[string]any{"id": l.id, "title": partsJSON(l.title), "url": partsJSON(l.url), "active": l.active, "hit": l.hit})
				for _, p := range append(l.title, l.url...) {
					if p.mark {
						marks++
					}
				}
			}
			got = normalize(map[string]any{"lines": ls, "hidden": hidden})
		}
		if !reflect.DeepEqual(got, want) {
			g, _ := json.Marshal(got)
			t.Fatalf("case %d %+v:\n got %s\nwant %s", i, c, g, sc.Text())
		}
	}
	if n != len(cases) || marks < 200 {
		t.Fatalf("oracle answered %d of %d; %d marks", n, len(cases), marks)
	}
}
