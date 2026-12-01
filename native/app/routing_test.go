package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

type routeSource struct {
	*firstSource
	defaults []any
}

const routeFixture = `{"schemaVersion":2,"status":"online","gateway":{"url":"http://127.0.0.1:8317","source":"plugin"},"why":null,
 "defaultModel":null,"providers":2,"models":[{"id":"group/auto","displayName":"auto","ownedBy":"magpie","group":true,"reasoning":false,"levels":[],"contextWindow":null},
 {"id":"deepseek/v4","displayName":"v4","ownedBy":"deepseek","group":false,"reasoning":true,"levels":["low","high"],"contextWindow":128000}],
 "quotas":[{"provider":"anthropic","account":"me@example.com","alias":null,"plan":"max","kind":"subscription","windows":[{"name":"5h","used":95,"limit":100,"resetsAt":null,"display":null}],"last":false,"error":null}],
 "live":[],"harnesses":[{"id":"codex","name":"Codex","installed":false,"signedIn":null,"inDock":false,"installLine":"npm i -g @openai/codex","loginLine":null}],
 "checkedAt":0,"autoGroup":false,"sharedMcp":true,"mcpServers":["github"],
 "setup":{"installLine":"i","serveLine":"s","pluginLine":"p","addSubscriptionLine":"magpie login","addKeyLine":"k","addLocalLine":"ollama","addGroupLine":null}}`

func (r *routeSource) RouteState(context.Context) (json.RawMessage, error) {
	return json.RawMessage(routeFixture), nil
}
func (r *routeSource) RouteSetDefault(_ context.Context, m *string) (json.RawMessage, error) {
	r.mu.Lock()
	r.defaults = append(r.defaults, *m)
	r.mu.Unlock()
	var st map[string]any
	json.Unmarshal([]byte(routeFixture), &st)
	st["defaultModel"] = *m
	b, _ := json.Marshal(st)
	return b, nil
}
func (r *routeSource) RouteSetSharedMcp(context.Context, bool) (json.RawMessage, error) {
	return json.RawMessage(routeFixture), nil
}

func (r *routeSource) RoutingAgentsPage(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`[{"id":"codex","name":"Codex","bin":"codex","version":"1.2.3","installed":false,"command":"codex --help","installLine":"npm i -g @openai/codex"}]`), nil
}

func (r *routeSource) OpenAgentMagpie(context.Context, string) error { return nil }

func TestRoutingPanel(t *testing.T) {
	src := &routeSource{firstSource: &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "closed"}}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 1400)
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
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	poll("the canvas", func() bool { return s.Workspace != nil })
	must(tt.Click("More"))
	tt.Frame()
	must(tt.Click("Routing"))
	poll("the panel", func() bool {
		return tt.HasText("127.0.0.1:8317 · 2 providers · 1 group · default direct") && tt.HasText("5% left")
	})
	must(tt.Click("Default deepseek/v4"))
	poll("the default", func() bool { return tt.HasText("127.0.0.1:8317 · 2 providers · 1 group · default deepseek/v4") })
	must(tt.Click("Agents"))
	poll("the agent inventory", func() bool { return tt.HasText("v1.2.3") && tt.HasText("MISSING") })
	must(tt.Click("Install"))
	poll("back to Routing", func() bool { return s.routing.open && s.routing.agents == nil })
	poll("the line", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.lines) == 1 })
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.routing.open {
		t.Fatal("Esc left the panel")
	}
}
