package app

import (
	"context"
	"encoding/json"
	"errors"
	"image"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// skinSource is the fixture with a Mac that keeps a skin: it holds a pick,
// refuses one (a read-only token), or fails.
type skinSource struct {
	*accountSource
	mu     sync.Mutex
	picks  []string
	answer string // "hold", "refuse" or "fail"
}

func (f *skinSource) PickSkin(_ context.Context, skin string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.picks = append(f.picks, skin)
	switch f.answer {
	case "refuse":
		return "", nil
	case "fail":
		return "", errors.New("offline")
	}
	return skin, nil
}

func (f *skinSource) picked() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.picks)
}

func (f *skinSource) set(answer string) {
	f.mu.Lock()
	f.answer = answer
	f.mu.Unlock()
}

func TestSkinSheetFlow(t *testing.T) {
	src := &skinSource{accountSource: &accountSource{fx: loadFixture(t)}, answer: "hold"}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 900)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	click := func(label string) {
		t.Helper()
		if err := tt.Click(label); err != nil {
			t.Fatalf("%s: %v; %q", label, err, tt.Texts())
		}
		tt.Frame()
	}
	poll("the fleet", func() bool { return s.localMachine() != nil && s.localMachine().Snapshot != nil })

	// ⋯ → Skin: Paper… (HeaderMore.tsx): the menu closes, the sheet opens.
	click("More")
	click("Skin: Paper…")
	if s.moreOpen || !s.skinSheet {
		t.Fatalf("the Skin row: menu %v, sheet %v", s.moreOpen, s.skinSheet)
	}
	for _, want := range []string{"Skin", "The whole app’s look, kept with your account: every Mac signed in to it, and every phone paired with them, wears the same one.", "Wearing Paper.", "Broadsheet", "报刊", "Newsprint, serif headlines and vermilion", "ALWAYS DARK", "ALWAYS LIGHT"} {
		if !tt.HasText(want) {
			t.Fatalf("sheet lacks %q: %q", want, tt.Texts())
		}
	}
	// The scrim does not close it.
	tt.ClickAt(8, 890)
	tt.Frame()
	if !s.skinSheet {
		t.Fatal("a click on the scrim closed the sheet")
	}

	// A pick is worn at once, sent, and the sheet stays open.
	click("Broadsheet")
	if s.Skin != "broadsheet" || !s.skinSheet {
		t.Fatalf("after Broadsheet: skin %q, sheet %v", s.Skin, s.skinSheet)
	}
	poll("the pick sent", func() bool { return slices.Equal(src.picked(), []string{"broadsheet"}) })
	if !tt.HasText("Wearing Broadsheet.") {
		t.Fatalf("hint: %q", tt.Texts())
	}

	// Refused (a read-only token): back to the one worn before.
	src.set("refuse")
	click("Neon")
	if s.Skin != "neon" {
		t.Fatalf("not worn first: %q", s.Skin)
	}
	poll("refused → back", func() bool { return s.Skin == "broadsheet" })

	// Failed: back too.
	src.set("fail")
	click("Riso")
	poll("failed → back", func() bool { return s.Skin == "broadsheet" && len(src.picked()) == 3 })

	// The Mac says another window picked one: the sheet follows.
	s.Skin = "sakura"
	tt.Frame()
	if !tt.HasText("Wearing Sakura.") {
		t.Fatalf("hint after a change elsewhere: %q", tt.Texts())
	}

	// ✕ and Escape close it.
	click("Close")
	if s.skinSheet {
		t.Fatal("✕ left the sheet open")
	}
	click("More")
	click("Skin: Sakura…")
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.skinSheet {
		t.Fatal("Escape left the sheet open")
	}
}

// A narrow window: two columns and no notes (skin-sheet.css · max-width 480px).
func TestSkinSheetNarrow(t *testing.T) {
	s := &Store{stop: StopWorkspaces, skinSheet: true}
	tt := ui.NewTester(s.View, 400, 900)
	tt.Frame()
	if !tt.HasText("Broadsheet") || tt.HasText("Newsprint, serif headlines and vermilion") {
		t.Fatalf("narrow sheet: %q", tt.Texts())
	}
}

// Every layer of every skin's texture is one the ground can draw, and draws something.
func TestSkinGroundDrawsEveryLayer(t *testing.T) {
	for id := range skinLooks {
		for _, night := range []bool{false, true} {
			if id == "poi" {
				if SkinGround(id, night, 100, 100, 1, 100, nil) != nil {
					t.Fatal("the POI monitor and window surfaces are flat")
				}
				continue
			}
			for i, l := range skinTextureOf(id, night) {
				tw, th := layerSize(l, 1180, 711)
				src, ok := layerSVG(l.Image, tw, th, 1180, 711, 1180)
				if !ok {
					t.Fatalf("%s night=%v layer %d: not drawable: %.120s", id, night, i, l.Image)
				}
				if _, err := ui.ParseSVG([]byte(src)); err != nil {
					t.Fatalf("%s layer %d: %v", id, i, err)
				}
			}
			img := drawGround(groundKey{id: id, night: night, w: 590, h: 356, scale: 0.5, vmaxDIP: 1180})
			if inked(img) == 0 {
				t.Fatalf("%s night=%v: the texture drew nothing", id, night)
			}
		}
	}
	if SkinGround("ink", false, 100, 100, 1, 100, nil) != nil || SkinGround("root", true, 100, 100, 1, 100, nil) != nil {
		t.Fatal("ink and root have no texture")
	}
}

func inked(img *image.RGBA) int {
	n := 0
	for i := 3; i < len(img.Pix); i += 4 {
		if img.Pix[i] > 0 {
			n++
		}
	}
	return n
}

// A pick through the machine's route: POST /api/skin {skin}, the skin held back; not a skin
// (400) is held "" on every door, as the interface says a refusal, and the page goes back.
func TestRemotePickSkin(t *testing.T) {
	var bodies []string
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/m/test/api/skin" {
			http.NotFound(w, r)
			return
		}
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(b))
		mu.Unlock()
		var in struct{ Skin string }
		json.Unmarshal(b, &in)
		w.Header().Set("Content-Type", "application/json")
		if !isSkinID(in.Skin) {
			w.WriteHeader(400)
			w.Write([]byte(`{"error":"Not a skin"}`))
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"skin": in.Skin})
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL + "/api/m/test"})
	r := &source.Remote{API: client}
	held, err := r.PickSkin(context.Background(), "riso")
	if err != nil || held != "riso" {
		t.Fatalf("pick riso: %q %v", held, err)
	}
	if held, err := r.PickSkin(context.Background(), "İnk"); held != "" || err != nil {
		t.Fatalf("a non-skin was held, or thrown: %q %v", held, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if bodies[0] != `{"skin":"riso"}` {
		t.Fatalf("body %q", bodies[0])
	}
}
