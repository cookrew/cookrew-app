package app

import (
	"encoding/base64"
	"fmt"
	"math/rand/v2"
	"net/http"
	"testing"
)

func TestArtifactDecodeMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(12, 5))
	bodies := []string{
		`{"kind":"note","name":"N","title":"İ title","markdown":"# 中文\n😀"}`,
		`{"kind":"note","name":"N","title":3,"markdown":"x"}`,
		`{"kind":"link","name":"L","url":"https://example.com/a"}`,
		`{"kind":"link","name":"L","url":"http:foo"}`,
		`{"kind":"link","name":"L","url":"  https://x.y  "}`,
		`{"kind":"link","name":"L","url":"javascript:alert(1)"}`,
		`{"kind":"link","name":"L","url":"https://"}`,
		`{"kind":"unavailable","name":"U","why":"gone 🙅"}`,
		`{"kind":"unavailable","why":"no name"}`,
		`[1,2]`, `null`, `not json`, `{"a":1}`, "<h1>hi</h1>", "\xff\xfe raw",
	}
	types := []string{"application/json", "application/json; charset=utf-8", " Text/HTML ", "text/markdown", "image/svg+xml", "application/pdf", "application/zip", ""}
	names := []string{"", "report%20%C4%B0.pdf", "%E4%B8%AD%E6%96%87.md", "%zz", "%C3", "%20%20", "plain.txt"}
	etags := []string{"", `"` + sha256Hex([]byte("x")) + `"`, `W/"abc"`, `"ABC"`}
	var cases []teamsCase
	for i := 0; i < 700; i++ {
		body := pick(r, bodies)
		h := http.Header{}
		js := map[string]string{}
		set := func(k, v string) {
			if v != "" {
				h.Set(k, v)
				js[k] = v
			}
		}
		set("content-type", pick(r, types))
		nameHeader := pick(r, []string{artifactNameHeader, "x-cookrew-file"})
		if r.IntN(2) == 0 {
			set(nameHeader, pick(r, names))
		}
		set("etag", pick(r, etags))
		fallback := pick(r, []string{"", "  card ", "İlk 😀"})
		q := map[string]any{"base64": base64.StdEncoding.EncodeToString([]byte(body)), "headers": js, "fallback": fallback, "nameHeader": nameHeader}
		cases = append(cases,
			teamsCase{call: oracleCall{"artifact", []any{q}}, ours: noBytes(decodeArtifact(h, []byte(body), fallback))},
			teamsCase{call: oracleCall{"fileResponse", []any{q}}, ours: noBytes(filePayload(h, []byte(body), nameHeader, fallback))})
		p := decodeArtifact(h, []byte(body), fallback)
		type show struct {
			As  string `json:"as"`
			URL string `json:"url,omitempty"`
			Why string `json:"why,omitempty"`
		}
		cases = append(cases, teamsCase{call: oracleCall{"showAs", []any{q}}, ours: show{showAs(p), p.URL, p.Why}})
	}
	rootBodies := []string{`{"roots":[{"name":"Home 中","path":"/Users/x"}]}`, `{"roots":[]}`, `{"roots":[{"name":"r","path":"rel"}]}`, `{"roots":null}`, `{}`, `[]`, `{"roots":[{"name":1,"path":"/a"}]}`}
	for _, b := range rootBodies {
		out, err := decodeFilesRoots([]byte(b))
		cases = append(cases, teamsCase{call: oracleCall{"filesRoots", []any{b}}, ours: out, throws: err != nil})
	}
	entry := func(name, kind string, extra string) string {
		return fmt.Sprintf(`{"name":%q,"kind":%q,"size":1,"mtimeMs":2%s}`, name, kind, extra)
	}
	for i := 0; i < 200; i++ {
		var es []string
		for j := r.IntN(4); j > 0; j-- {
			es = append(es, entry(pick(r, []string{"a.txt", "İ 中.md", "", ".", "..", "a/b", "ok😀"}), pick(r, []string{"dir", "file", "other", "link"}), pick(r, []string{"", `,"mime":"text/plain"`, `,"mime":3`})))
		}
		list := "[" + joinComma(es) + "]"
		b := fmt.Sprintf(`{"path":"p","entries":%s,"truncated":%s}`, list, pick(r, []string{"true", "false", `"no"`}))
		out, err := decodeFilesListing([]byte(b))
		cases = append(cases, teamsCase{call: oracleCall{"filesListing", []any{b}}, ours: out, throws: err != nil})
	}
	root := &fileRoot{"Home", "/h"}
	for _, at := range []filesLocation{
		{Kind: "roots"}, {Kind: "folder", Root: root, Folders: []string{}}, {Kind: "folder", Root: root, Folders: []string{"a", "中"}},
		{Kind: "file", Root: root, Folders: []string{"a"}, Name: "x.md"},
	} {
		cases = append(cases, teamsCase{call: oracleCall{"filesBack", []any{at}}, ours: filesBack(&at)})
	}
	checkTeams(t, cases)
}

func joinComma(xs []string) string {
	out := ""
	for i, x := range xs {
		if i > 0 {
			out += ","
		}
		out += x
	}
	return out
}

func noBytes(p artifactPayload) artifactPayload {
	p.Bytes = nil
	return p
}
