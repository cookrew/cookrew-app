package app

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// settingsSource is the routing source with Launch settings, the Magpie guide and Share with my devices.
type settingsSource struct {
	*routeSource
	status  source.LaunchStatus
	saves   []source.LaunchChoices
	refuse  string
	live    source.MagpieValues
	pages   int
	issued  []string
	acts    []string
	keys    []source.SharedKey
	pending []source.PendingKey
}

func (f *settingsSource) LaunchStatus(context.Context) (*source.LaunchStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	st := f.status
	return &st, nil
}

func (f *settingsSource) SaveLaunch(_ context.Context, c source.LaunchChoices) (*source.LaunchStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.saves = append(f.saves, c)
	if f.refuse != "" {
		return nil, &source.LaunchRefused{Reason: f.refuse}
	}
	f.status.Values, f.status.Restart = c, c != f.status.Running
	st := f.status
	return &st, nil
}

func (f *settingsSource) MagpieLive(context.Context) (*source.MagpieLive, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	v := f.live
	return &source.MagpieLive{Values: &v, Pinned: f.status.Pinned}, nil
}

func (f *settingsSource) SetMagpieLive(_ context.Context, name string, on bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if name == "magpie" {
		f.live.Magpie = on
	} else {
		f.live.MagpieRemote = on
	}
	return nil
}

func (f *settingsSource) ModelDesktops(context.Context) (*source.ModelDesktops, error) {
	provider := "studio"
	return &source.ModelDesktops{SignedIn: true, Desktops: []source.ModelDesktop{
		{ID: "demo-build", Name: "Build Server", Online: true},
		{ID: "quiet", Name: "Quiet Box", Online: true, ProviderID: &provider},
	}}, nil
}

func (f *settingsSource) UseModelDesktop(context.Context, source.ModelDesktop, bool) error {
	return nil
}

func (f *settingsSource) OpenMagpiePage(context.Context, []string) (*source.MagpiePage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pages++
	return &source.MagpiePage{Why: "Magpie is switched off in Launch settings."}, nil
}

func (f *settingsSource) CloudModels(context.Context) (*source.CloudModels, error) {
	off := false
	return &source.CloudModels{On: &off}, nil
}

func (f *settingsSource) SetCloudModels(context.Context, bool) error { return nil }

func (f *settingsSource) ShareList(context.Context) (*source.ShareList, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return &source.ShareList{Keys: slices.Clone(f.keys), Pending: slices.Clone(f.pending), Where: &source.ShareWhere{OnNetwork: false}}, nil
}

func (f *settingsSource) ShareIssue(_ context.Context, device string, daily float64) (*source.ShareIssued, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if daily != 5 {
		return nil, errors.New("unexpected cap")
	}
	f.issued = append(f.issued, device)
	limit := "$0.00/$5.00 per day"
	f.keys = append(f.keys, source.SharedKey{ID: "k1", Device: device, Limit: &limit})
	return &source.ShareIssued{ID: "k1", Device: device, Key: "sk-shown-once"}, nil
}

func (f *settingsSource) ShareAct(_ context.Context, action source.ShareAction, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.acts = append(f.acts, string(action)+" "+id)
	if action == source.ShareRevoke {
		f.keys = slices.DeleteFunc(f.keys, func(k source.SharedKey) bool { return k.ID == id })
	}
	if action == source.ShareResolve {
		f.pending[0].Clearable = true
	}
	if action == source.ShareClear {
		f.pending = nil
	}
	return nil
}

func settingsHarness(t *testing.T, src *settingsSource, height int) (*Store, *ui.Tester, func(string, func() bool), func(string)) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	t.Cleanup(cancel)
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, height)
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
	return s, tt, poll, click
}

func newSettingsSource(t *testing.T) *settingsSource {
	values := source.LaunchChoices{Registry: defaultRegistry, InteractiveBrowser: true, MultiInstance: true, Multiplexer: "herdr"}
	return &settingsSource{
		routeSource: &routeSource{firstSource: &firstSource{accountSource: &accountSource{fx: loadFixture(t)}, stage: "closed"}},
		status:      source.LaunchStatus{Values: values, Running: values, Pinned: []string{"interactiveBrowser"}},
		live:        source.MagpieValues{Magpie: true, MagpieRemote: false},
	}
}

func TestLaunchSettings(t *testing.T) {
	src := newSettingsSource(t)
	s, tt, poll, click := settingsHarness(t, src, 2200)
	poll("the canvas", func() bool { return s.Workspace != nil })
	click("More")
	click("Launch settings")
	// The devices come with the machine list; a device's "· Models as …" with the model desktops,
	// read apart (routing_options.go · g.peers). Both are waited for, not the first alone.
	poll("the sheet", func() bool {
		return tt.HasText("Terminal host") && tt.HasText("Use Magpie") && tt.HasText("Studio Mac") && tt.HasText("· This computer") &&
			s.modelGuide.peers != nil
	})
	// Pinned: said, and not changeable.
	if !tt.HasText("Set by COOKREW_INTERACTIVE_BROWSER for this launch. Start Cookrew without it to change this here.") {
		t.Fatalf("pinned note: %q", tt.Texts())
	}
	// Devices: this computer, online ones by name, offline last; one in use says so.
	order := []string{"Studio Mac", "· This computer", "Build Server", "Quiet Box", "Old Laptop"}
	texts := tt.Texts()
	last := -1
	for _, want := range order {
		at := slices.Index(texts, want)
		if at <= last {
			t.Fatalf("device order %q in %q", order, texts)
		}
		last = at
	}
	if !tt.HasText("No workspaces yet · online · Models as studio/…") || !tt.HasText("1 workspace · offline") {
		t.Fatalf("captions: %q", texts)
	}
	// The new device row is the New device sheet's own door, and this app has none
	// yet: the renderer draws it only where it can open one (SheetDevices.tsx · onNew).
	if tt.HasText("New device") {
		t.Fatalf("a New device row without a sheet: %q", tt.Texts())
	}
	// A host change says what moves; Discard puts it back.
	click("Terminal host tmux")
	poll("the move", func() bool { return tt.HasText("1 change") && tt.HasText("Save and move agents") })
	click("Discard")
	poll("discarded", func() bool { return !tt.HasText("1 change") })
	// A refused save keeps the draft and says why, with Advanced open.
	src.mu.Lock()
	src.refuse = "invalid-registry"
	src.mu.Unlock()
	click("Run workspaces independently")
	click("Save")
	poll("the refusal", func() bool { return tt.HasText("Use an https address.") && tt.HasText("Registry") })
	src.mu.Lock()
	src.refuse = ""
	src.mu.Unlock()
	click("Save")
	poll("saved", func() bool { return tt.HasText("Saved. Restart Cookrew to use these.") })
	src.mu.Lock()
	saved := src.saves[len(src.saves)-1]
	src.mu.Unlock()
	if saved.MultiInstance || saved.Multiplexer != "herdr" {
		t.Fatalf("saved %+v", saved)
	}
	// The live switch saves itself, and Magpie remote follows Magpie.
	click("Use another computer’s Magpie")
	poll("remote on", func() bool { return s.modelGuide.remoteOn() })
	click("Open Magpie settings")
	poll("the page refusal", func() bool { return tt.HasText("Magpie is switched off in Launch settings.") })
	// Esc closes Magpie's sheet first (it holds the keys while it is up), then the launch sheet.
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.modelGuide.sheetOpen || s.launch == nil {
		t.Fatalf("one Esc: the Magpie sheet %v, the launch sheet %v", s.modelGuide.sheetOpen, s.launch != nil)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.launch != nil {
		t.Fatal("Esc left the sheet")
	}
}

func TestShareWithMyDevices(t *testing.T) {
	src := newSettingsSource(t)
	src.live.MagpieRemote = true
	src.pending = []source.PendingKey{{Name: "cookrew-share-old", Device: "old", At: "11:02"}}
	s, tt, poll, click := settingsHarness(t, src, 2600)
	poll("the canvas", func() bool { return s.Workspace != nil })
	click("More")
	click("Routing")
	poll("the section", func() bool {
		return tt.HasText("SHARE WITH MY DEVICES") && tt.HasText("A key may have been left behind") && s.modelGuide.remoteOn()
	})
	if !tt.HasText("Magpie here answers only this computer. In Magpie, open Settings › Gateway and share it on the network, then check again.") {
		t.Fatalf("off-network: %q", tt.Texts())
	}
	// The pending key: cleared only after a check allows it.
	click("Clear warning")
	if s.share.resolving["cookrew-share-old"] {
		t.Fatal("Clear warning went out before a check")
	}
	click("Revoke and check")
	poll("clearable", func() bool {
		return s.share.list != nil && len(s.share.list.Pending) == 1 && s.share.list.Pending[0].Clearable && !s.share.resolving["cookrew-share-old"]
	})
	click("Clear warning")
	poll("cleared", func() bool { return !tt.HasText("A key may have been left behind") })
	// The Add menu offers Magpie's page for keys, and another computer's Magpie with the remote switch on.
	click("Add")
	if !tt.HasText("API key") || !tt.HasText("Another computer’s Magpie") {
		t.Fatalf("add menu: %q", tt.Texts())
	}
	click("Add")
	// A key: made, shown once, Done turns it on and forgets it; Revoke takes it back.
	typeIn := func(label, v string) {
		f, ok := tt.AccessByRole(ui.RoleTextField, label)
		if !ok {
			t.Fatalf("no %s", label)
		}
		tt.ClickAt(f.Bounds.X+f.Bounds.W/2, f.Bounds.Y+f.Bounds.H/2)
		tt.Key(ui.Super, ui.KeyA)
		tt.Type(v)
		tt.Frame()
	}
	typeIn("Device name", "laptop")
	typeIn("Daily cap (USD)", "5")
	click("Make a key")
	poll("the key", func() bool { return tt.HasText("sk-shown-once") })
	click("Done: turn it on")
	poll("done", func() bool { return !tt.HasText("sk-shown-once") && tt.HasText("$0.00/$5.00 per day") })
	click("Revoke laptop")
	poll("revoked", func() bool { return tt.HasText("No device has a key yet.") })
	src.mu.Lock()
	defer src.mu.Unlock()
	want := []string{"resolve cookrew-share-old", "clear cookrew-share-old", "done k1", "revoke k1"}
	if !slices.Equal(src.acts, want) || !slices.Equal(src.issued, []string{"laptop"}) {
		t.Fatalf("acts %q issued %q", src.acts, src.issued)
	}
}

func TestSignInURL(t *testing.T) {
	line := "magpie login claude"
	for _, c := range []struct{ said, want string }{
		{"magpie login claude\nOpen https://claude.ai/oauth/authorize?code=1 to sign in.", "https://claude.ai/oauth/authorize?code=1"},
		{"magpie login claude\nmagpie opens at login, in the tray", ""},
		{"magpie login claude\nLogin: waiting on http://127.0.0.1:5173/callback", ""},
		{"magpie login claude\nSign in at https://a.example/x, then https://b.example/y).", "https://b.example/y"},
	} {
		if got := oauthURL(line, c.said); got != c.want {
			t.Errorf("oauthURL(%q) = %q, want %q", c.said, got, c.want)
		}
	}
}
