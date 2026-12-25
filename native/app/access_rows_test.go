package app

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// endpointSource is the first run's source with main's endpoint channels (access-ipc.ts).
type endpointSource struct {
	*firstSource
	mu     sync.Mutex
	saved  []source.EndpointForm
	active *source.AccessEndpoint
}

func (e *endpointSource) state() *source.AccessState {
	st := &source.AccessState{KeyStore: "keychain", Active: e.active}
	st.Rows = append(st.Rows, struct{ ID, Title, Does string }{"endpoint", "Use your own endpoint", "Any service."})
	return st
}

func (e *endpointSource) AccessState(context.Context) (*source.AccessState, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.state(), nil
}

func (e *endpointSource) AccessSave(_ context.Context, f source.EndpointForm) (*source.AccessAnswer, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.saved = append(e.saved, f)
	if f.BaseURL == "" {
		return &source.AccessAnswer{Field: "baseUrl", Why: "Address is empty. Type the service’s address."}, nil
	}
	e.active = &source.AccessEndpoint{Protocol: f.Protocol, BaseURL: f.BaseURL, Host: "api.example.com", Model: f.Model, Tools: []string{"Pi", "Claude Code"}}
	return &source.AccessAnswer{OK: true, State: e.state()}, nil
}

func (e *endpointSource) AccessClear(context.Context) (*source.AccessState, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.active = nil
	return e.state(), nil
}

func TestEndpointRows(t *testing.T) {
	src := &endpointSource{firstSource: &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "preflight"}}
	ctx, cancel := context.WithTimeout(context.Background(), testSlow*8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 2400)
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
		tt.Frame()
	}
	typeIn := func(label, value string) {
		t.Helper()
		f, ok := tt.AccessByRole(ui.RoleTextField, label)
		if !ok {
			t.Fatalf("no %s field", label)
		}
		tt.ClickAt(f.Bounds.X+f.Bounds.W/2, f.Bounds.Y+f.Bounds.H/2)
		tt.Type(value)
		tt.Frame()
	}
	poll("the endpoint row", func() bool { return tt.HasText("Use your own endpoint") })
	must(tt.Click("Set up"))
	must(tt.Click("Check and save"))
	poll("the refusal", func() bool { return tt.HasText("Address is empty. Type the service’s address.") })
	tt.Frame()
	if f, _ := tt.AccessByRole(ui.RoleTextField, "Address"); !f.Focused || !f.Invalid {
		t.Fatalf("the refused field is not focused and invalid: %+v", f)
	}
	typeIn("Address", "https://api.example.com")
	typeIn("Key", "k-123")
	typeIn("Model", "m-1")
	if f, _ := tt.AccessByRole(ui.RoleTextField, "Key"); !f.Password {
		t.Fatal("the key is not masked")
	}
	must(tt.Click("Check and save"))
	poll("ready", func() bool { return tt.HasText("Ready: agents run on your own endpoint.") })
	// Edit opens on what is saved, with the key empty: main keeps it.
	must(tt.Click("Edit"))
	poll("the edit form", func() bool { return tt.HasText("Check and save") })
	if f, _ := tt.AccessByRole(ui.RoleTextField, "Address"); f.Value != "https://api.example.com" {
		t.Fatalf("edit opens on %q", f.Value)
	}
	must(tt.Click("Check and save"))
	poll("the edit saves", func() bool { return !s.access.busy && !tt.HasText("Checking…") && !tt.HasText("Check and save") })
	src.mu.Lock()
	last := src.saved[len(src.saved)-1]
	src.mu.Unlock()
	if last.Key != "" || last.Model != "m-1" {
		t.Fatalf("edit sent %+v", last)
	}
	if s.access.form != nil {
		t.Fatal("the form kept the key after the save")
	}
	must(tt.Click("Remove"))
	poll("removed", func() bool {
		return !tt.HasText("Ready: agents run on your own endpoint.") && tt.HasText("Use your own endpoint")
	})
}
