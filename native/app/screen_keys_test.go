package app

import (
	"bytes"
	"image/jpeg"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"
)

// On every way in, a computer's screen has a row of the keys a phone's keyboard has not got, and a
// modifier pressed there is held for one key, from the row or from the phone's keyboard.
func TestAComputersKeysOverThePhonesKeyboard(t *testing.T) {
	onEveryKeyboard(t, "computer", func(t *testing.T, w *screenWorld, tt *ui.Tester) {
		press := func(labels ...string) {
			t.Helper()
			for _, label := range labels {
				if err := tt.Click(label); err != nil {
					t.Fatal(err)
				}
				tt.Frame()
			}
		}
		const command, control, shift, option = "Command, for the next key", "Control, for the next key", "Shift, for the next key", "Option, for the next key"
		one := func(what string, want map[string]any) {
			t.Helper()
			if active, _ := tt.TextInputActive(); !active {
				t.Fatalf("%s: a press on the row took the phone's keyboard away", what)
			}
			tt.Frame()
			tt.Frame()
			got := w.keys()
			if len(got) != 1 {
				t.Fatalf("%s sent %v", what, got)
			}
			for _, field := range []string{"key", "code", "mods", "control", "text"} {
				if got[0][field] != want[field] {
					t.Fatalf("%s sent %v, want %v", what, got[0], want)
				}
			}
		}
		w.keys()
		press("Escape")
		one("esc", map[string]any{"key": "Escape", "code": "Escape"})
		press(option, shift, "Left")
		one("⌥⇧←", map[string]any{"key": "ArrowLeft", "code": "ArrowLeft", "mods": 9})
		press("Left")
		one("← after it", map[string]any{"key": "ArrowLeft", "code": "ArrowLeft"})
		press(command)
		tt.Type("T") // a phone's keyboard makes a capital of a first letter by itself
		one("⌘ and T", map[string]any{"key": "t", "code": "KeyT", "mods": 4})
		tt.Type("t")
		one("t after it", map[string]any{"key": "t", "code": "", "text": "t"})
		press(control)
		tt.Type("c")
		one("⌃C", map[string]any{"key": "c", "code": "KeyC", "mods": 2, "control": true})
		press(command)
		tt.Key(0, ui.KeyBackspace)
		one("⌘⌫", map[string]any{"key": "Backspace", "code": "Backspace", "mods": 4})
		press(command, command+": held")
		tt.Type("a")
		one("⌘ let go, then a", map[string]any{"key": "a", "code": "", "text": "a"})
		press("Escape")
		one("esc after it", map[string]any{"key": "Escape", "code": "Escape"})
		press(command)
		tt.Type(",")
		one("⌘,", map[string]any{"key": ",", "code": "", "mods": 4})
		press(shift, "Select all in the page’s field")
		one("All", map[string]any{"key": "a", "code": "KeyA", "mods": 2})
		press("Hide the keyboard")
		if _, ok := tt.Find("Escape"); ok || w.v.kbd.mods != 0 {
			t.Fatal("the keyboard gone, its keys stay")
		}
	})
	for _, use := range []string{"", "phone"} {
		onEveryKeyboard(t, use, func(t *testing.T, w *screenWorld, tt *ui.Tester) {
			if _, ok := tt.Find("Escape"); ok {
				t.Fatalf("a computer's keys on a card of %q", use)
			}
		})
	}
}

// Pictures of the row, for the eyes (COOKREW_MARK_SHOTS).
func TestScreenKeysShots(t *testing.T) {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, macPage(), &jpeg.Options{Quality: 92}); err != nil {
		t.Fatal(err)
	}
	s, _ := nativeStore(t, "screen://main", nil)
	mac := &sharpMac{Source: s.src, far: true}
	s.src = mac
	v := s.openCast("c1", "", nil)
	mac.h.OnOpen()
	mac.h.OnMessage(map[string]any{"t": "ready", "w": 1600.0, "h": 1000.0, "revision": 1.0})
	mac.h.OnMessage(map[string]any{"t": "status", "state": "live", "use": "computer", "input": true})
	mac.h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": b.Bytes(), "meta": map[string]any{"revision": 1.0, "displayScale": 1.0}})
	v.kbd.open, v.kbd.field = true, p3KbdPad
	for _, w := range []int{390, 844, 320} {
		tt := ui.NewTester(func(c *ui.Context) {
			RegisterFonts()
			k := InkOf(s.Skin, false)
			ui.Box(c).Size(float32(w), 480).Children(func() {
				v.view(c, k, "page", float32(w), 480)
				s.p3KeyLayer(c, k, float32(w), 480)
			})
		}, w, 480)
		tt.SetPreferences(ui.Preferences{TextScale: 1, Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse})
		v.kbd.mods = 0
		tt.Frame()
		tt.Frame()
		for _, key := range screenKeys {
			if at, ok := tt.Find(key.label); !ok || at.H < 44 || at.W < 28 {
				t.Errorf("at %d wide %s is %v by %v under a finger, want 44 by 28", w, key.label, at.W, at.H)
			}
		}
		foot, _ := tt.Find("keys of the computer")
		if at, ok := tt.Find("Hide keyboard"); !ok || at.Y+at.H > foot.Y {
			t.Errorf("at %d wide the frame's own buttons lie under the keys: %v, the row is at %v", w, at, foot)
		}
		markShot(t, tt, map[int]string{390: "keys-upright", 844: "keys-side", 320: "keys-narrow"}[w])
		v.kbd.mods = p3Meta | p3Shift
		tt.Frame()
		tt.Frame()
		markShot(t, tt, map[int]string{390: "keys-upright-held", 844: "keys-side-held", 320: "keys-narrow-held"}[w])
	}
}

// On every way in, a viewer's own keyboard sends a shortcut with a digit or a sign to a computer's
// screen, and leaves it to Cookrew over a page or a phone's screen, or one that takes no input.
func TestAShortcutWithASignReachesAComputer(t *testing.T) {
	press := func(w *screenWorld, key ui.Key, held ui.Modifiers) []map[string]any {
		w.tt.ClickAt(200, 100) // the view has the keys
		w.keys()
		w.tt.Key(held, key)
		w.tt.Frame()
		return w.keys()
	}
	onEveryScreen(t, "computer", func(t *testing.T, w *screenWorld) {
		for key, want := range map[ui.Key]string{ui.KeyComma: ",", ui.KeyBracketLeft: "[", ui.KeyMinus: "-", ui.KeyEqual: "=", ui.KeySlash: "/", ui.Key4: "4"} {
			got := press(w, key, ui.Super|ui.Shift)
			if len(got) != 1 || got[0]["key"] != want || got[0]["mods"] != 12 {
				t.Errorf("⇧⌘%s sent %v", want, got)
			}
		}
		if got := press(w, ui.KeyComma, 0); slices.ContainsFunc(got, func(m map[string]any) bool { return m["t"] == "key" }) {
			t.Errorf("a comma alone went as a key: %v", got)
		}
		w.v.device.Input = false
		if got := press(w, ui.KeyComma, ui.Super); len(got) != 0 {
			t.Errorf("a screen that takes no input was sent %v", got)
		}
	})
	for _, use := range []string{"", "phone"} {
		onEveryScreen(t, use, func(t *testing.T, w *screenWorld) {
			if got := press(w, ui.KeyComma, ui.Super); len(got) != 0 {
				t.Errorf("a card of %q was sent %v", use, got)
			}
		})
	}
}
