package app

import (
	"math/rand/v2"
	"testing"
)

// pets/*.ts against pet_pick.go, pet_dock.go and pet_items.go (parity/oracle/pets.mjs).

var petNames = []string{"agent 2", "agent 10", "Agent 1", "agent 1", "İnk", "ınk", "ink", "中文", "纸墨", "🎨 bot", "émile", "Emile", "a", "B", "b10", "b9", "", " x", "Ωmega", "ß", "SS", "agent 02", "👩‍💻"}

var petURLs = []string{"https://例子.测试/路径", "http://user:pw@example.com:8080/a/b?q#f", "https://localhost/x", "http://127.0.0.1:3000", "about:blank",
	"file:///Users/a/b/c.html", "https://EXAMPLE.com", "https://ex.com/", "not a url", "https://İ.com", "https://a.b:443/x", "https://xn--fsq.com",
	"https://[::1]/", "javascript:alert(1)", " https://a.b/c ", "https://a.b/%E4%B8%AD", "https://a.b/中/文", "http://a.b", "https://docs.github.com/en/x/y/z",
	"https://a.b/c d", "HTTPS://Mixed.Case.Org/Path", "ftp://a.b/c", "https://a/b", "https://127.0.0.1.nip.io/", "https://a.b:8443", "", "https://emoji🎨.com/x"}

func petRandRow(r *rand.Rand, i int) map[string]any {
	return map[string]any{
		"ID":   []string{"a", "b", "c", "İd", "中", "z"}[r.IntN(6)] + string(rune('0'+i%10)) + string(rune('a'+i/10)),
		"Name": petNames[r.IntN(len(petNames))], "Preset": "claude", "Orch": r.IntN(4) == 0, "Active": r.IntN(5) != 0,
		"Phase": []string{"waiting", "working", "done", "quiet", "idle", "failed"}[r.IntN(6)], "Unread": r.IntN(2) == 0,
		"LastActivityAt": float64(1_700_000_000_000 - r.IntN(6)*15*60_000),
	}
}

func petRowOf(m map[string]any) petRow {
	return petRow{ID: m["ID"].(string), Name: m["Name"].(string), Preset: m["Preset"].(string), Orch: m["Orch"].(bool), Active: m["Active"].(bool),
		Phase: m["Phase"].(string), Unread: m["Unread"].(bool), LastActivityAt: m["LastActivityAt"].(float64)}
}

func petBoxArr(b petBox) []float64 { return []float64{b.Left, b.Top, b.Width, b.Height} }

func TestPetOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(14, 1201))
	var cases []map[string]any
	var gots []any
	add := func(c map[string]any, got any) { cases = append(cases, c); gots = append(gots, got) }
	const now = 1_700_000_000_000.0

	for i := 0; i < 1500; i++ {
		n := r.IntN(16)
		var rows []map[string]any
		var prs []petRow
		for j := 0; j < n; j++ {
			m := petRandRow(r, j)
			rows = append(rows, m)
			prs = append(prs, petRowOf(m))
		}
		most, width := []int{8, 6, 3, 2, 1, 0}[r.IntN(6)], float64(r.IntN(1400))
		shown, more := pickPets(prs, now, most)
		pairs := func(ps []pet) [][]string {
			out := [][]string{}
			for _, p := range ps {
				out = append(out, []string{p.Row.ID, p.Mood})
			}
			return out
		}
		moods := []any{}
		for _, p := range prs {
			if m := petMoodOf(p, now); m != "" {
				moods = append(moods, m)
			} else {
				moods = append(moods, nil)
			}
		}
		add(map[string]any{"op": "pick", "rows": orEmpty(rows), "now": now, "max": most, "width": width}, []any{pairs(shown), pairs(more), moods, petMax(width)})
	}
	for i := 0; i < 1500; i++ {
		a, b := petRandRow(r, 1), petRandRow(r, 2)
		if i%3 == 0 {
			b["Name"] = a["Name"]
		}
		c := petByName(petRowOf(a), petRowOf(b))
		sign := 0
		if c < 0 {
			sign = -1
		} else if c > 0 {
			sign = 1
		}
		add(map[string]any{"op": "byName", "a": a, "b": b}, sign)
	}
	for i := 0; i < 1000; i++ {
		var ids []string
		owners := map[string][]string{}
		for j, n := 0, r.IntN(14); j < n; j++ {
			id := "it" + string(rune('a'+j))
			ids = append(ids, id)
			for k := 0; k < r.IntN(3); k++ {
				owners[id] = append(owners[id], "ag"+string(rune('0'+r.IntN(6))))
			}
		}
		var focus []string
		for k := 0; k < r.IntN(5); k++ {
			focus = append(focus, "ag"+string(rune('0'+r.IntN(6))))
		}
		most := r.IntN(10)
		shown, more := pickItems(ids, owners, focus, most)
		add(map[string]any{"op": "items", "ids": orEmpty(ids), "owners": owners, "focus": orEmpty(focus), "max": most}, []any{orEmpty(shown), orEmpty(more)})
	}
	for _, u := range petURLs {
		add(map[string]any{"op": "url", "url": u}, []string{faviconOf(u), petHostPath(u), itemHostOf(u)})
	}
	f := func(lo, hi int) float64 { return float64(lo + r.IntN(hi-lo+1)) }
	box := func() petBox { return petBox{f(-50, 1400), f(-50, 900), f(0, 900), f(0, 700)} }
	raws := []string{"", "{}", `{"x":1,"bottom":2}`, `{"x":"1","bottom":2}`, "null", "[1,2]", `{"x":1e400,"bottom":2}`, "garbage", `{"x":-5.5,"bottom":0,"y":3}`, ` {"bottom":7, "x":3} `}
	for i := 0; i < 2500; i++ {
		side := []string{"left", "right"}[r.IntN(2)]
		face, full, sheet, troop := box(), box(), box(), box()
		g := map[string]any{"face": petBoxArr(face), "full": petBoxArr(full), "sheet": petBoxArr(sheet), "troop": petBoxArr(troop), "side": side,
			"vw": f(200, 1800), "vh": f(200, 1200), "id": "p" + string(rune('0'+r.IntN(3))), "open": "p" + string(rune('0'+r.IntN(3))),
			"gap": f(-20, 300) + r.Float64(), "x": f(-100, 2000) + 0.5, "bottom": f(-100, 1500) - 0.5, "tw": f(0, 500), "th": f(0, 900),
			"raw": raws[r.IntN(len(raws))], "cw": f(0, 500), "ch": f(0, 600), "gap2": f(0, 20), "bandTop": f(0, 120), "bandBottom": f(200, 1200),
			"n": r.IntN(30), "size": r.IntN(9) - 1, "page": r.IntN(12) - 3, "laneL": f(0, 60), "laneR": f(0, 60),
			"inT": f(0, 100), "inL": f(0, 80), "inR": f(0, 80), "inB": f(0, 40), "tools": f(0, 900), "shared": r.IntN(2) == 0,
			"ids": []string{"a", "b", "c", "d"}[:r.IntN(5)], "exclude": []string{"a", "x", ""}[r.IntN(3)], "first": []string{"c", "a", "z"}[:r.IntN(4)],
			"sb": f(0, 1200), "dt": nil, "tt": nil}
		if r.IntN(2) == 0 {
			g["dt"] = f(0, 1200)
		}
		if r.IntN(2) == 0 {
			g["tt"] = f(0, 1200)
		}
		num := func(k string) float64 { return g[k].(float64) }
		vw, vh := num("vw"), num("vh")
		home := petHome(num("gap"), vw)
		cl := clampSpot(petSpot{num("x"), num("bottom")}, num("tw"), num("th"), vw, vh)
		var read any
		if s, ok := readSpot(g["raw"].(string)); ok {
			read = map[string]any{"x": s.X, "bottom": s.Bottom}
		}
		cl2, ct := cardPlacement(face, num("cw"), num("ch"), vw, vh, side, num("gap2"), num("bandTop"), num("bandBottom"))
		tt, th, tl, tr := nameTagSpot(face, side, vw)
		n, size, page := g["n"].(int), g["size"].(int), g["page"].(int)
		ps, pe, pr, pl := stripPage(n, size, page)
		mx, my := columnMiddle(side, full, sheet, num("tw"))
		dl, dtp := dockedSpot(side, full, sheet, num("tw"), num("th"), vw, vh)
		rl, rt := rowSpot(side, face, num("tools"), num("tw"), num("th"), vw, g["shared"].(bool))
		order, dim := dockedOrder(g["ids"].([]string), g["exclude"].(string), g["first"].([]string))
		dims := []string{}
		for _, id := range []string{"a", "b", "c", "d"} {
			if dim[id] {
				dims = append(dims, id)
			}
		}
		var dtop, ttop *float64
		if v, ok := g["dt"].(float64); ok {
			dtop = &v
		}
		if v, ok := g["tt"].(float64); ok {
			ttop = &v
		}
		ptr := func(p *float64) any {
			if p == nil {
				return nil
			}
			return *p
		}
		got := map[string]any{
			"click":    []string{petClick(g["open"].(string), g["id"].(string)), petClick(g["id"].(string), g["id"].(string))},
			"home":     map[string]any{"x": home.X, "bottom": home.Bottom},
			"clamp":    map[string]any{"x": cl.X, "bottom": cl.Bottom},
			"read":     read,
			"card":     map[string]any{"left": cl2, "top": ct},
			"tag":      []any{tt, th, ptr(tl), ptr(tr)},
			"strip":    []any{stripFaces(side, vw), stripRoom(side, vw), dockedCount(n, side, vw), laneWidth(vw)},
			"page":     map[string]any{"start": ps, "end": pe, "rest": pr, "last": pl},
			"sheetBox": petBoxArr(sheetBox(full, num("laneL"), num("laneR"))),
			"sheetOf":  petBoxArr(sheetOf(full, num("inT"), num("inL"), num("inR"), num("inB"))),
			"middle":   map[string]any{"x": mx, "y": my},
			"docked":   map[string]any{"left": dl, "top": dtp},
			"row":      map[string]any{"left": rl, "top": rt},
			"near":     nearDock(side, troop, full, sheet),
			"order":    []any{orEmpty(order), dims},
			"morph":    faceTransform(face, troop),
			"floor":    stageFloor(num("sb"), dtop, vh, ttop),
		}
		add(map[string]any{"op": "geo", "g": g}, got)
	}
	titles := []string{"", "  ", "Docs", "  hello world", "İstanbul", "ıi", "中文标题", "🎨 Palette", "👩‍💻dev", "ß-straße", "# Heading\n\nbody", "\n\n## _x_ `y`\nz", "> quote", "***", "ŉ apostrophe", "ǅ", "123 go", "—dash", "ﬁle"}
	for i := 0; i < 800; i++ {
		text := titles[r.IntN(len(titles))] + []string{"", "\nmore", "\n\n# two"}[r.IntN(3)]
		owners := []string{"ag1", "ag2"}[:r.IntN(3)]
		var node map[string]any
		var card Card
		switch r.IntN(3) {
		case 0:
			url := petURLs[r.IntN(len(petURLs))]
			title := titles[r.IntN(len(titles))]
			node = map[string]any{"id": "b1", "kind": "browser", "name": "Browser", "url": url, "tabs": []any{
				map[string]any{"id": "t1", "url": "https://other.org/", "title": "Other"},
				map[string]any{"id": "t2", "url": url, "title": title}}, "activeTabId": []string{"t2", "t1", "nope"}[r.IntN(3)]}
			card = Card{ID: "b1", Kind: "browser", Name: "Browser", URL: url, Tabs: []CardTab{{ID: "t1", URL: "https://other.org/", Title: "Other"}, {ID: "t2", URL: url, Title: title}}, ActiveTabID: node["activeTabId"].(string)}
		case 1:
			node = map[string]any{"id": "n1", "kind": "note", "name": titles[r.IntN(len(titles))], "content": text + "\n1\n2\n3\n4\n5\n6\n7\n8\n9"}
			card = Card{ID: "n1", Kind: "note", Name: node["name"].(string), Content: node["content"].(string)}
		default:
			node = map[string]any{"id": "t1", "kind": "terminal", "name": "T"}
			card = Card{ID: "t1", Kind: "terminal", Name: "T"}
		}
		var face any
		if it, ok := itemFaceOf(card, orEmpty(owners)); ok {
			face = []any{it.ID, it.Kind, it.Title, it.Sub, it.Owners, it.Icon, it.Body, it.Host, it.Initial, it.Line}
		}
		add(map[string]any{"op": "item", "node": node, "owners": orEmpty(owners), "text": text}, []any{face, noteFirstLine(text), petBrowserLetter(text), petNoteLetter(text)})
	}

	lines := oracleRun(t, "pets.mjs", cases)
	bad := 0
	for i, want := range lines {
		if ok, g := sameSkinJSON(gots[i], want); !ok {
			bad++
			if bad <= 6 {
				t.Errorf("case %d %v %.300v\n got  %.700s\n want %.700s", i, cases[i]["op"], cases[i], g, want)
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d cases differ", bad, len(cases))
	}
	t.Logf("%d cases, 0 differ", len(cases))
}
