package shell

import "fmt"

// THE MAC'S KEYBOARD FOCUS, FOR A PHONE (T4: a tap on a Mac's text field never
// raised the phone's keyboard). A browser card's page says where its fields
// are (page-fields.ts); a screen card has no page, so the daemon asks the app,
// which holds the Accessibility grant remote control already needs, what has
// the focus now. A phone opens its keyboard when that is a text field
// (pixel-instance.ts · watchFields, native/app/p3_fields.go).

// FocusedElement is what the system says has the keyboard focus: its role and
// subrole (AX's), and where it is in global screen points, when it says.
type FocusedElement struct {
	Role, Subrole string
	X, Y, W, H    float64
	HasRect       bool
}

// Focuser is a Native that can read the focus (a Mac with cgo · focus_darwin_cgo.go).
type Focuser interface {
	// KeyFocus is the element typing would reach now (Native.Focus raises the app's own window).
	KeyFocus() (FocusedElement, error)
}

// FieldOf says whether an element of this role takes typing, and which phone
// keyboard suits it (page-fields.ts · FieldMode). A terminal's text area is a
// field: the phone should type into it as into any other.
func FieldOf(role, subrole string) (editable bool, mode string) {
	switch subrole {
	case "AXSecureTextField":
		return true, "password"
	case "AXSearchField":
		return true, "search"
	}
	switch role {
	case "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField":
		return true, "text"
	}
	return false, "text"
}

// focus answers `$shell:focus`: {editable, mode, rect?} in global points.
func (b *Bridge) focus() (any, error) {
	f, ok := b.Native.(Focuser)
	if !ok {
		return nil, fmt.Errorf("shell: this app cannot read the focus here")
	}
	el, err := f.KeyFocus()
	if err != nil {
		return nil, err
	}
	editable, mode := FieldOf(el.Role, el.Subrole)
	out := map[string]any{"editable": editable, "mode": mode}
	if editable && el.HasRect && el.W > 0 && el.H > 0 {
		out["rect"] = map[string]any{"x": el.X, "y": el.Y, "width": el.W, "height": el.H}
	}
	return out, nil
}
