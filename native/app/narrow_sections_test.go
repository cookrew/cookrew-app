package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE ROUTING PANEL'S SECTIONS AT A PHONE'S WIDTH (owner 12-27: 「走读页面中各类显示不全并修复」). Each is
// drawn w wide on a wider sheet with what a real machine puts in it, and nothing of it may stand past
// w, nor be squeezed to a few letters a line. A phone's panel leaves 322 of 390, and 252 of 320.

type sharingSource struct{ p5GuideSource }

func (sharingSource) ShareList(context.Context) (*source.ShareList, error) { return nil, errNotHere }
func (sharingSource) ShareIssue(context.Context, string, float64) (*source.ShareIssued, error) {
	return nil, errNotHere
}
func (sharingSource) ShareAct(context.Context, source.ShareAction, string) error { return errNotHere }

func TestRoutingsSectionsStandInAPhonesWidth(t *testing.T) {
	asShipped(t)
	at, half, most, full := 1798332000000.0, 42.0, 96.0, 100.0
	limit := "$20 a day · $3.10 used today"
	guide := &source.ModelDesktops{}
	raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "p5-guide.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, guide); err != nil {
		t.Fatal(err)
	}
	online := func() *RouteState {
		return &RouteState{Status: "online", DefaultModel: ptr("group/release-notes-and-review"),
			Models: []RouteModel{{ID: "group/release-notes-and-review", Group: true}, {ID: longModel, OwnedBy: "openrouter", Reasoning: true, Levels: []string{"low", "medium", "high"}}},
			Harnesses: []HarnessRow{{ID: "claude", Name: "Claude Code", Installed: true, SignedIn: boolPtr(false), LoginLine: strPtr("claude")},
				{ID: "agy", Name: "Antigravity CLI", InstallLine: "curl -fsSL https://antigravity.google/cli/install.sh | bash"}},
			Quotas: []RouteQuota{{Provider: "claude", Alias: strPtr("Claude Max"), Account: strPtr("someone@example.com"), Plan: strPtr("max 20x"), Kind: "subscription",
				Windows: []RouteQuotaWindow{{Name: "5-hour", Used: &half, Limit: &full, ResetsAt: &at}, {Name: "weekly opus", Used: &most, Limit: &full, ResetsAt: &at}}}},
			Live: []RouteDecision{{TerminalID: "rr-planner", Group: strPtr("group/release-notes-and-review"), Model: strPtr(longModel), At: at, TtftMs: &half}}}
	}
	inUse := func(as string) func(s *Store, c *ui.Context, k Ink, w float32) {
		return func(s *Store, c *ui.Context, k Ink, w float32) {
			used := *guide
			used.Desktops = append([]source.ModelDesktop(nil), guide.Desktops...)
			used.Desktops[0].ProviderID = &as
			s.modelGuide.peers = &used
			s.devicesGuide(c, k, w, "On that computer, use Connect an AI account above.")
		}
	}
	sections := map[string]func(s *Store, c *ui.Context, k Ink, w float32){
		"cloud models": func(s *Store, c *ui.Context, k Ink, w float32) {
			s.modelGuide.cloud = &source.CloudModels{On: boolPtr(false)}
			s.cloudModelsRow(c, k, w)
		},
		"status":       func(s *Store, c *ui.Context, k Ink, w float32) { s.routeBody(c, k, s.routing.state, w) },
		"account ways": func(s *Store, c *ui.Context, k Ink, w float32) { s.accountWays(c, k, w) },
		"share":        func(s *Store, c *ui.Context, k Ink, w float32) { s.shareDevicesView(c, k, w) },
		"share, a key": func(s *Store, c *ui.Context, k Ink, w float32) {
			s.share.issued = &source.ShareIssued{ID: "k", Device: "laptop", Key: strings.Repeat("mk_0123456789", 5)}
			s.shareDevicesView(c, k, w)
		},
		"endpoint": func(s *Store, c *ui.Context, k Ink, w float32) { s.endpointForm(c, k, w) },
		"your computers": func(s *Store, c *ui.Context, k Ink, w float32) {
			s.devicesGuide(c, k, w, "On that computer, use Connect an AI account above.")
		},
		"your computers, in use":       inUse("denis-s-macbook"),
		"your computers, in use, long": inUse("denis-s-macbook-pro-in-the-back-room"),
		"sign-in": func(s *Store, c *ui.Context, k Ink, w float32) {
			s.setupRun = &setupRun{running: true, line: "claude login", lastLine: "claude login\nSign in at https://claude.example.com/oauth/authorize?code=true"}
			s.signInLink(c, k, w)
		},
	}
	for name, draw := range sections {
		for _, w := range []float32{520, 322, 252} { // 520: a window between a phone's and a desk's
			t.Run(name+" "+itoa(int(w)), func(t *testing.T) {
				fx := loadFixture(t)
				s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, ctx: t.Context(), src: sharingSource{p5GuideSource{p2DeskSource{accountSource: &accountSource{fx: fx}}}}, update: func(f func()) {}}
				s.routing = &routing{state: online(), read: true, available: true, open: true, catalogue: true}
				if name == "account ways" {
					s.routing.state = &RouteState{Status: "absent"}
					s.routing.state.Setup.InstallLine = "curl -fsSL https://usemagpie.ai/install.sh | sh"
				}
				s.modelGuide.live = &source.MagpieLive{Values: &source.MagpieValues{Magpie: true, MagpieRemote: true}}
				s.modelGuide.peers = guide
				s.access.state = &source.AccessState{}
				s.access.form = &source.EndpointForm{Protocol: "anthropic"}
				s.share.list = &source.ShareList{Where: &source.ShareWhere{}, Keys: []source.SharedKey{{ID: "a", Device: "Denis’s MacBook Pro", Limit: &limit}},
					Pending: []source.PendingKey{{Name: "n", Device: "laptop", At: "09:12", Clearable: true}}}
				tt := ui.NewTester(func(c *ui.Context) {
					RegisterFonts()
					ui.Scroll(c).Fill().Children(func() {
						ui.Column(c).Width(w).Label("section").Children(func() { draw(s, c, InkOf("ink", false), w) })
					})
				}, int(w)+400, 5000)
				tt.Frame()
				writePNG(t, filepath.Join("..", "parity", "out", "narrow-"+strings.NewReplacer(" ", "-", ",", "").Replace(name)+"-"+itoa(int(w))+".png"), tt.Image())
				said := 0
				for _, n := range tt.AccessAll() {
					if n.Name == "" || n.Name == "section" || n.Bounds.H == 0 {
						continue
					}
					said++
					if n.Bounds.X+n.Bounds.W > w+3 { // a button's hard shadow is 2
						t.Errorf("%.60q ends at %.0f, past %.0f", n.Name, n.Bounds.X+n.Bounds.W, w)
					}
					// A short name too: five letters or more in a tall, thin box are set one or two to a line.
					if len([]rune(n.Name)) > 4 && n.Bounds.W < 30 && n.Bounds.H > 40 || len([]rune(n.Name)) > 30 && n.Bounds.W < 60 {
						t.Errorf("%.60q is squeezed to %.0f wide", n.Name, n.Bounds.W)
					}
				}
				if said < 2 {
					t.Fatalf("the section drew %d things: %q", said, tt.Texts())
				}
			})
		}
	}
}
