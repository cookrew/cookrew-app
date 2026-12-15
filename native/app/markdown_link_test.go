package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// Owner, 12-15: an agent's reply that says [run 49457122599](https://…)
// showed the brackets and the URL; it now reads as the words, a link.

func TestMarkdownLinksParse(t *testing.T) {
	href := "https://github.com/cookrew/cookrew-app/actions/runs/49457122599"
	got := ParseInline("[run 49457122599](" + href + ") is green")
	want := []MdInline{
		{Type: "link", Href: href, Children: []MdInline{{Type: "text", Value: "run 49457122599"}}},
		{Type: "text", Value: " is green"},
	}
	if !sameInline(got, want) {
		t.Fatalf("got %+v", got)
	}
	// Bold inside the label stays bold; the label is parsed, not raw.
	got = ParseInline("see [**docs**](https://cookrew.dev/docs) now")
	if len(got) != 3 || got[1].Type != "link" || got[1].Href != "https://cookrew.dev/docs" ||
		len(got[1].Children) != 1 || got[1].Children[0].Type != "strong" {
		t.Fatalf("bold label: %+v", got)
	}
	// A lone [x], an empty label, an empty destination and a non-web scheme stay
	// words: a reply is not allowed to hand file: or javascript: to the OS.
	for _, src := range []string{
		"[x] not a link",
		"[](" + href + ")",
		"[x]()",
		"[x](javascript:alert(1))",
		"[x](/relative/path)",
		"[x](https://has space)",
		"[x](https://unclosed",
	} {
		for _, n := range ParseInline(src) {
			if n.Type == "link" {
				t.Errorf("%q parsed as a link", src)
			}
		}
	}
}

func sameInline(a, b []MdInline) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].Type != b[i].Type || a[i].Value != b[i].Value || a[i].Href != b[i].Href || !sameInline(a[i].Children, b[i].Children) {
			return false
		}
	}
	return true
}

// A reply's link is a link to assistive technology, named by its label — and
// the words around it are still in the paragraph.
func TestAReplyLinkIsDrawnAsALink(t *testing.T) {
	const src = "shipped in [run 49457122599](https://github.com/cookrew/cookrew-app/actions/runs/49457122599) today"
	k := InkOf("velvet", false)
	tt := ui.NewTester(func(c *ui.Context) {
		Markdown(c, k, src, 560)
	}, 800, 200)
	tt.Frame()
	if _, ok := tt.AccessByRole(ui.RoleLink, "run 49457122599"); !ok {
		t.Fatalf("no link named by its label: %v", tt.Texts())
	}
	joined := strings.Join(tt.Texts(), "")
	for _, want := range []string{"shipped in", "run 49457122599", "today"} {
		if !strings.Contains(joined, want) {
			t.Errorf("%q is missing from %q", want, joined)
		}
	}
	// And it is drawn as one: the transcript's deep amber, where the ink of the
	// words around it is not.
	img := ui.Render(func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Paper).Padding(16).Children(func() { Markdown(c, k, src, 560) })
	}, 640, 120, 1)
	keepShot(t, "reply-link", img)
	glow := 0
	for y := 0; y < 120; y++ {
		for x := 0; x < 640; x++ {
			r, g, b, _ := img.At(x, y).RGBA()
			if absInt(int(r>>8)-0x8a) < 50 && absInt(int(g>>8)-0x4b) < 60 && int(b>>8) < 60 {
				glow++
			}
		}
	}
	if glow < 20 {
		t.Fatalf("the link's amber is not drawn (%d pixels)", glow)
	}
}

func absInt(n int) int {
	if n < 0 {
		return -n
	}
	return n
}
