package shell

import (
	"errors"
	"testing"
)

// focusNative is a Native that can read the focus.
type focusNative struct {
	*fakeNative
	el  FocusedElement
	err error
}

func (f *focusNative) KeyFocus() (FocusedElement, error) { return f.el, f.err }

func TestFieldOfRoles(t *testing.T) {
	for _, c := range []struct {
		role, subrole string
		editable      bool
		mode          string
	}{
		{"AXTextField", "", true, "text"},
		{"AXTextArea", "", true, "text"}, // an editor, a terminal
		{"AXComboBox", "", true, "text"},
		{"AXTextField", "AXSecureTextField", true, "password"},
		{"AXTextField", "AXSearchField", true, "search"},
		{"AXButton", "", false, "text"},
		{"AXWebArea", "", false, "text"},
		{"AXStaticText", "", false, "text"},
		{"", "", false, "text"},
	} {
		editable, mode := FieldOf(c.role, c.subrole)
		if editable != c.editable || mode != c.mode {
			t.Errorf("%s/%s: %v %q, want %v %q", c.role, c.subrole, editable, mode, c.editable, c.mode)
		}
	}
}

func TestFocusAsk(t *testing.T) {
	b, n, _ := bridge()
	// An app that cannot read the focus says so: a phone then keeps its ⌨ only.
	if _, err := b.Ask("$shell:focus", nil); err == nil {
		t.Fatal("a Native with no focus reader answered")
	}

	f := &focusNative{fakeNative: n, el: FocusedElement{Role: "AXTextField", Subrole: "AXSearchField", X: 100, Y: 40, W: 300, H: 28, HasRect: true}}
	b.Native = f
	out, err := b.Ask("$shell:focus", nil)
	if err != nil {
		t.Fatal(err)
	}
	m := out.(map[string]any)
	r, _ := m["rect"].(map[string]any)
	if m["editable"] != true || m["mode"] != "search" || r["x"] != 100.0 || r["y"] != 40.0 || r["width"] != 300.0 || r["height"] != 28.0 {
		t.Fatalf("answered %v", m)
	}

	// A button has the focus: not a field, and no rect to aim a keyboard at.
	f.el = FocusedElement{Role: "AXButton", X: 1, Y: 1, W: 10, H: 10, HasRect: true}
	out, _ = b.Ask("$shell:focus", nil)
	if m := out.(map[string]any); m["editable"] != false || m["rect"] != nil {
		t.Fatalf("a button answered %v", m)
	}

	// Nothing focused (the system said nothing) is not a field.
	f.el = FocusedElement{}
	out, _ = b.Ask("$shell:focus", nil)
	if m := out.(map[string]any); m["editable"] != false {
		t.Fatalf("nothing answered %v", m)
	}

	f.err = errors.New("no Accessibility grant")
	if _, err := b.Ask("$shell:focus", nil); err == nil {
		t.Fatal("a failed read answered")
	}
}
