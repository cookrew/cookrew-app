package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// Signing in on the Mac's page from a phone: the page's password field (the
// field watch says its mode) gets the typed characters, and the phone never
// shows or keeps them: the bar echoes dots and says it is a password.
func TestP3APasswordIsSentNeverShown(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	line := &p3RecLine{}
	v := p3BarCast(t, 1180, 700, true)
	v.device, v.line, v.hasRev, v.revision, v.frameRev, v.id = nil, line, true, 3, 3, "rr-browser"
	s.cast = v
	view := func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		ui.Box(c).Size(1180, 760).Children(func() {
			v.viewWith(c, k, "the page", 1180, 700, nil)
			s.useLayers(c, k, 1180, 760)
		})
	}
	tt := ui.NewTester(view, 1180, 760)
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse})
	tt.Frame()
	tt.Frame()
	v.tookFields(castFields{revision: 3, focusEditable: true, focusMode: "password"}, nowMs())
	if err := tt.Click("Show keyboard"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	tt.Frame()
	if !tt.HasText(keyBarModeWords["password"]) {
		t.Fatalf("the bar does not say it is a password: %q", tt.Texts())
	}
	tt.Type("hunter2")
	tt.Frame()
	tt.Frame()
	if active, _ := tt.TextInputActive(); !active {
		t.Fatal("the secure hidden field did not take the focus")
	}
	var sent strings.Builder
	for _, m := range line.take() {
		if m["t"] == "key" || m["t"] == "text" { // one key a character, or a run as one text
			if s, ok := m["text"].(string); ok {
				sent.WriteString(s)
			}
		}
	}
	if sent.String() != "hunter2" {
		t.Fatalf("the page got %q", sent.String())
	}
	for _, text := range tt.Texts() {
		if strings.Contains(text, "hunter") {
			t.Fatalf("the password is on the phone's screen: %q", tt.Texts())
		}
	}
	if strings.Contains(v.kbd.typed, "hunter") || v.kbd.typed != strings.Repeat("•", 7) {
		t.Fatalf("the echo keeps %q", v.kbd.typed)
	}
	// Back in a text field: what is typed shows again.
	v.tookFields(castFields{revision: 3, focusEditable: true, focusMode: "email"}, nowMs())
	tt.Type("@")
	tt.Frame()
	tt.Frame()
	if !strings.HasSuffix(v.kbd.typed, "@") {
		t.Fatalf("an email's characters are not echoed: %q", v.kbd.typed)
	}
}
