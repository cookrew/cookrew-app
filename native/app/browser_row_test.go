package app

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

type stillSource struct {
	accountSource
	jpeg []byte
}

func (s *stillSource) BrowserStill(context.Context, string) ([]byte, error) { return s.jpeg, nil }

// A browser on the board: its chips, its still and its showing page; searched,
// its sites with the hit first and the rest counted; and its card as a part.
func TestBrowserRowAndNode(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	fx := loadFixture(t)
	ws := fx.Machines[0].Snapshot.Workspaces[0]
	card := Card{ID: "browser-x", Name: "Docs", Kind: "browser", URL: "https://example.org/",
		Tabs: []CardTab{
			{ID: "t1", URL: "https://example.org/", Title: "Example Domain"},
			{ID: "t2", URL: "https://docs.example.org/guide", Title: "Guide"},
			{ID: "t3", URL: "https://a.io/", Title: "A"}, {ID: "t4", URL: "https://b.io/", Title: "B"},
			{ID: "t5", URL: "https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC", Title: ""},
		}, ActiveTabID: "t1"}
	img := image.NewRGBA(image.Rect(0, 0, 160, 90))
	img.Set(1, 1, color.RGBA{200, 10, 10, 255})
	var b bytes.Buffer
	jpeg.Encode(&b, img, nil)
	updates := make(chan func(), 16)
	s := &Store{Machines: fx.Machines, Workspace: &Workspace{Nodes: []Card{card}}, List: WorkspaceList{ActiveID: ws.ID}, ctx: ctx,
		src: &stillSource{accountSource: accountSource{fx: fx}, jpeg: b.Bytes()}, update: func(fn func()) { updates <- fn }}
	tt := ui.NewTester(s.View, 1180, 760)
	if err := tt.Click("Search the board"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	for _, want := range []string{"BROWSER", "5 TABS", ws.Name, "Example Domain — https://example.org/"} {
		if !tt.HasText(want) {
			t.Fatalf("row lacks %q: %q", want, tt.Texts())
		}
	}
	// The still comes from another goroutine, and other updates may land first:
	// wait for the picture itself.
	for s.browser.stills["browser-x"].img == nil {
		tt.Frame()
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("the still never came")
		}
	}
	tt.Frame()
	if _, ok := tt.Find("Docs"); !ok {
		t.Fatal("no row")
	}

	// Searched: the hit site leads, the showing one next, three in all.
	tt.Type("guide")
	tt.Frame()
	if !tt.HasText("https://docs.example.org/guide") || !tt.HasText("+ 2 more sites") || tt.HasText("Example Domain — https://example.org/") {
		t.Fatalf("sites: %q", tt.Texts())
	}
	lines, hidden := siteLines(card, "guide", sitesShown)
	if lines[0].id != "t2" || lines[1].id != "t1" || hidden != 2 {
		t.Fatalf("order %v %d", lines, hidden)
	}
	// An address is read decoded (decodeURI).
	if lines, _ := siteLines(card, "日本", 5); lines[0].id != "t5" || lines[0].url[1].text != "日本" || !lines[0].url[1].mark {
		t.Fatalf("decoded %v", lines[0])
	}

	// The card part: full, then mini.
	opened := 0
	view := func(mini bool) func(*ui.Context) {
		return func(c *ui.Context) {
			k := InkOf(s.Skin, false)
			s.browserNode(c, k, card, 320, 220, mini, func() { opened++ })
		}
	}
	nt := ui.NewTester(view(false), 400, 300)
	for _, want := range []string{"Docs", "example.org", "BROWSER · 5 TABS", "CLICK TO ZOOM", "Open in your browser", "Close this card"} {
		if !nt.HasText(want) {
			t.Fatalf("card lacks %q: %q", want, nt.Texts())
		}
	}
	nt.ClickAt(160, 120) // the body, under the chrome
	if opened != 1 {
		t.Fatalf("open %d", opened)
	}
	mt := ui.NewTester(view(true), 400, 300)
	if !mt.HasText("Docs") || mt.HasText("BROWSER · 5 TABS") {
		t.Fatalf("mini: %q", mt.Texts())
	}
}
