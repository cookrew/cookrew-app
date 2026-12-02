package app

import (
	"sync"
	"time"

	"github.com/egoist/mygo/ui"
)

// D-P5-1 · an input method's preedit is never the field's text until the
// input method commits it (FEATURE-GAPS D1).
//
// MyGo's text input keeps the preedit out of the bound value while composing
// (editor_input.go · widgetTextInput: "the bound value contains committed
// text"), and a key typed meanwhile is the input method's (darwin keyDown:
// withholds it while there is marked text) — so Enter picks a candidate rather
// than submitting, as Chrome's isComposing does. The one hole is the focus
// leaving: ui/text_input_client.go · textInputAdapter.release calls the
// field's UnmarkText, and UnmarkText keeps the marked text as typed. A press
// on CREATE while Pinyin still showed "w s" committed "w s", and "QA ws" was
// created as "QA w s". (The darwin surface asks the input method to
// discardMarkedText at the same moment, but its answer arrives at a field that
// no longer has the focus and is dropped.)
//
// The rule here is the owner's: a composition the user did not confirm is
// given up when the focus leaves, never committed. Upstream that is a
// one-line change in release (cancel — SetMarkedText("") then UnmarkText —
// rather than UnmarkText); until it lands, every text input in the app is made
// through these constructors, which remember the field's committed value while
// it composes and put it back when the frame after shows the composition gone
// with the focus. The input method's own commit (insertText) only ever comes to
// the focused field, so it is never undone.

// imeMemo is one field's last frame: whether it composed, and its value then.
type imeMemo struct {
	composing bool
	value     string
	seen      time.Time
}

var imeMemos = struct {
	sync.Mutex
	by    map[*string]*imeMemo
	swept time.Time
}{by: map[*string]*imeMemo{}}

// imeKeep applies the rule to a text input just built on value.
func imeKeep(el ui.Element, value *string) ui.Element {
	if value == nil {
		return el
	}
	now := time.Now()
	imeMemos.Lock()
	defer imeMemos.Unlock()
	m := imeMemos.by[value]
	if m == nil {
		m = &imeMemo{}
		imeMemos.by[value] = m
	}
	composing, focused := el.Composing(), el.Focused()
	if m.composing && !composing && !focused && *value != m.value {
		// The composition ended with the focus: release committed the preedit.
		*value = m.value
	}
	m.composing, m.value, m.seen = composing, *value, now
	// A field bound to a value that went away is forgotten after a while.
	if now.Sub(imeMemos.swept) > time.Minute {
		for v, old := range imeMemos.by {
			if now.Sub(old.seen) > time.Minute {
				delete(imeMemos.by, v)
			}
		}
		imeMemos.swept = now
	}
	return el
}

// imeTextInputBase is ui.TextInputBase under the rule above.
func imeTextInputBase(c *ui.Context, value *string) ui.Element {
	return imeKeep(ui.TextInputBase(c, value), value)
}

// imeTextInput is ui.TextInput under the rule above.
func imeTextInput(c *ui.Context, value *string) ui.Element {
	return imeKeep(ui.TextInput(c, value), value)
}

// imeTextArea is ui.TextArea under the rule above.
func imeTextArea(c *ui.Context, value *string) ui.Element {
	return imeKeep(ui.TextArea(c, value), value)
}

// imeTextAreaBase is ui.TextAreaBase under the rule above.
func imeTextAreaBase(c *ui.Context, value *string) ui.Element {
	return imeKeep(ui.TextAreaBase(c, value), value)
}
