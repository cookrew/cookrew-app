// Package shell is the native app's side of what cookrewd's electron shim
// cannot do without a screen (src/main/daemon/electron-shim.ts · $shell:*):
// desktop notifications, the menu bar item (remote-tray.ts), focusing the
// window, and relaunching; and the system's words back to the daemon:
// cookrew:// links, a second launch, sleep and the screen lock, the window's
// focus. The Electron shell had these from Electron; here MyGo draws them
// (Native), and the owner link carries them.
package shell

import (
	"bytes"
	"fmt"
	"golang.org/x/image/draw"
	"image"
	"image/jpeg"
	"image/png"
	_ "image/png" // the window's picture, for its size
	"sync/atomic"

	"github.com/cookrew/cookrew-app/native/core/desk"
)

// Rect is a picture's area, in screen points.
type Rect struct{ X, Y, W, H float64 }

// Display is one screen, as Electron's screen.getAllDisplays gives them.
type Display struct {
	ID          string
	X, Y, W, H  float64
	ScaleFactor float64
	Primary     bool
}

// Frame is one display as the daemon's cast path takes it: a JPEG, already
// fitted to the long side it asked for, or nil when the screen could not be
// read (as when Screen Recording is not granted).
type Frame struct {
	DisplayID string
	JPEG      []byte
	Width     float64
	Height    float64
}

// Native is what the desktop does with the daemon's asks (MyGo in main).
type Native interface {
	// Notify shows a notification; clicked and failed say what came of it.
	Notify(n Note, clicked func(), failed func(why string))
	CloseNotification(id string)
	// SetTray shows the menu bar item, or removes it (nil).
	SetTray(t *Tray)
	// Focus brings the window to the front.
	Focus()
	// Identity is the app's own name, bundle identifier and executable: the
	// daemon's process is the runtime, not the app (shell_identity.go).
	Identity() Identity
	// Displays are the screens, as the daemon maps a cast to them.
	Displays() []Display
	// Frames captures every display, each fitted to maxSide.
	Frames(maxSide int) ([]Frame, error)
	// Rect captures one area of the screen, fitted to maxSide.
	Rect(r Rect, maxSide int) ([]byte, error)
	// Window captures the app's own window (PNG): the wall's pictures, the phone's app shot.
	Window() ([]byte, error)
	// Ask puts a question to the person (a restart, a payment over its limit):
	// the index of the button chosen.
	Message(m Message) (int, error)
	// ScreenRecording says whether this app may record the screen, as the
	// system answers today (it is the grant the app holds, not the daemon's).
	ScreenRecording() bool
	// Accessibility says whether this app may drive other apps' windows:
	// remote control's clicks and keystrokes need it (isTrustedAccessibilityClient).
	Accessibility() bool
	// AccessibilityAsk raises the system's own question first, which is what
	// adds the app to the Accessibility list; it answers whether it is trusted.
	AccessibilityAsk() bool
	// TouchIDAvailable is canPromptTouchID: a sensor with a finger enrolled,
	// reachable now. Only the app's identity can present the system's sheet.
	TouchIDAvailable() bool
	// TouchID draws the system's sheet with reason and waits for the person:
	// "approved", "refused" (a wrong finger), "cancelled" or "unavailable".
	TouchID(reason string) string
	// SecretsAvailable says the app can seal values: the key in its login
	// keychain is there, or can be made.
	SecretsAvailable() bool
	// Seal encrypts a value for a file (~/.cookrew/secrets), answering base64
	// of the sealed bytes; Unseal opens those again, refusing anything else.
	Seal(plain string) (string, error)
	Unseal(sealed string) (string, error)
	// SecretsKey is the key itself, base64: the daemon's safeStorage seals
	// synchronously, and an ask is not — the same bytes, the same AES-GCM.
	SecretsKey() (string, error)
}

// Hand is the app's own hand, where it has one (Windows: core/desk, SendInput).
// A Mac's is the daemon's osascript helper (mac-bridge.ts), which needs no
// ask; a Native without a Hand answers $shell:input with a refusal.
type Hand interface {
	// InputState says whether input can land now: not while the secure
	// desktop (the lock screen, a UAC prompt) has the keyboard and mouse.
	InputState() (desk.State, error)
	// InputGesture does one of the daemon's gestures (vphone-input.ts) on a
	// display, in the points of the frame the viewer was shown. Its error is
	// a sentence for the viewer: a window run as administrator, a lock.
	InputGesture(display string, frame desk.Points, g desk.Gesture) error
}

// Identity is who the app is, as the system lists it: the bundle's file name
// (System Settings shows that, not CFBundleName), its identifier, and whether
// it is a packaged bundle at all.
type Identity struct {
	Name, Bundle, Exe string
	Packaged          bool
}

// Clipboard is the system clipboard's text, where the daemon has no way to it
// of its own: on Windows there is no pbcopy or pbpaste (W3, native/WINDOWS-W3.md).
// Optional: a Native without it answers no clipboard asks.
type Clipboard interface {
	// ClipboardText is the text the clipboard holds, "" when it holds none.
	ClipboardText() (string, error)
	// SetClipboardText puts text on the clipboard, in place of what it held.
	SetClipboardText(text string) error
}

// Message is a question only a person can answer (dialog.showMessageBox).
type Message struct {
	Title, Text, Detail string
	Buttons             []string
	Default, Cancel     int
	Question            bool
}

// Note is a notification the daemon asked for.
type Note struct {
	ID, Title, Body string
	Silent          bool
}

// Tray is the menu bar item: its title, tooltip and rows; Choose runs row i.
type Tray struct {
	Title, ToolTip string
	Rows           []Row
	Choose         func(i int)
}

// Row is one of the tray menu's rows.
type Row struct {
	Label              string
	Separator, Enabled bool
}

// Bridge turns the daemon's $shell:* events into Native calls, and the
// system's into $shell:* sends.
type Bridge struct {
	Native Native
	// Send is the owner link's send (ownerlink.Link.Send).
	Send func(channel string, args ...any) error
	// Window is the owner link's window event (ownerlink.Link.Window).
	Window func(target, name string, args ...any) error

	relaunch atomic.Bool
	// h264s are the live views' encoders (h264.go).
	h264s h264Sessions
	// streams is the screen region the desk card watches (stream.go);
	// openStream opens one (nil: the platform's own).
	streams    streams
	openStream func(StreamRequest) (screenStream, error)
}

// Ask answers the daemon's own asks (owner-link.ts · ask): the screens, a
// screen's frames, an area of one, the app's window.
func (b *Bridge) Ask(channel string, args []any) (any, error) {
	switch channel {
	case "$shell:screen":
		m, _ := first(args).(map[string]any)
		return b.screen(str(m["op"]), m)
	case "$shell:identity":
		id := b.Native.Identity()
		return map[string]any{"name": id.Name, "bundle": id.Bundle, "exe": id.Exe, "packaged": id.Packaged}, nil
	case "$shell:capture":
		return b.capture(first(args))
	case "$shell:image":
		return b.fitImage(first(args))
	case "$shell:h264":
		return b.h264(first(args)) // a live view's H.264 (h264.go)
	case "$shell:stream":
		return b.stream(first(args)) // a screen region watched, not sampled (stream.go)
	case "$shell:focus":
		return b.focus() // what has the keyboard focus, for a phone's keyboard (focus.go)
	case "$shell:open":
		// Windows' daemon has no `open` of its own (open.go).
		return b.open(first(args))
	case "$shell:input":
		return b.input(first(args))
	case "$shell:dialog":
		m, _ := first(args).(map[string]any)
		if str(m["op"]) != "message" {
			return nil, fmt.Errorf("shell: no dialog op %q", str(m["op"]))
		}
		q := Message{Title: str(m["title"]), Text: str(m["text"]), Detail: str(m["detail"]), Question: m["type"] == "question"}
		q.Default, q.Cancel = num(m["defaultId"], 0), num(m["cancelId"], -1)
		if list, ok := m["buttons"].([]any); ok {
			for _, b := range list {
				if label := str(b); label != "" {
					q.Buttons = append(q.Buttons, label)
				}
			}
		}
		n, err := b.Native.Message(q)
		if err != nil {
			return nil, err
		}
		return map[string]any{"response": n}, nil
	case "$shell:seal":
		m, _ := first(args).(map[string]any)
		sealed, err := b.Native.Seal(str(m["plain"]))
		if err != nil {
			return nil, err
		}
		return map[string]any{"sealed": sealed}, nil
	case "$shell:unseal":
		m, _ := first(args).(map[string]any)
		plain, err := b.Native.Unseal(str(m["sealed"]))
		if err != nil {
			return nil, err
		}
		return map[string]any{"plain": plain}, nil
	case "$shell:secrets":
		switch str(m2(args, "op")) {
		case "available":
			return map[string]any{"available": b.Native.SecretsAvailable()}, nil
		case "key":
			key, err := b.Native.SecretsKey()
			if err != nil {
				return nil, err
			}
			return map[string]any{"key": key}, nil
		}
		return nil, fmt.Errorf("shell: no secrets op %q", str(m2(args, "op")))
	case "$shell:clipboard":
		return b.clipboard(first(args))
	case "$shell:grant":
		switch name := str(m2(args, "name")); name {
		case "screen":
			return map[string]any{"status": grantWords(b.Native.ScreenRecording())}, nil
		case "accessibility":
			// prompt: raise the system's own question first, which is what puts
			// the app in the Accessibility list (Electron's isTrustedAccessibilityClient(true)).
			if m2(args, "prompt") == true {
				return map[string]any{"status": grantWords(b.Native.AccessibilityAsk())}, nil
			}
			return map[string]any{"status": grantWords(b.Native.Accessibility())}, nil
		default:
			return nil, fmt.Errorf("shell: no grant %q", name)
		}
	case "$shell:touchid":
		switch op := str(m2(args, "op")); op {
		case "available":
			return map[string]any{"available": b.Native.TouchIDAvailable()}, nil
		case "prompt":
			return map[string]any{"result": b.Native.TouchID(str(m2(args, "reason")))}, nil
		default:
			return nil, fmt.Errorf("shell: no touchid op %q", op)
		}
	}
	return nil, fmt.Errorf("shell: nothing hears %s", channel)
}

func (b *Bridge) screen(op string, m map[string]any) (any, error) {
	switch op {
	case "displays":
		displays := b.Native.Displays()
		out := make([]any, len(displays))
		primary := ""
		for i, d := range displays {
			out[i] = map[string]any{"id": d.ID, "x": d.X, "y": d.Y, "width": d.W, "height": d.H, "scaleFactor": d.ScaleFactor}
			if d.Primary {
				primary = d.ID
			}
		}
		if primary == "" && len(displays) > 0 {
			primary = displays[0].ID
		}
		return map[string]any{"displays": out, "primary": primary}, nil
	case "frames":
		maxSide := num(m["maxSide"], 1280)
		frames, err := b.Native.Frames(maxSide)
		if err != nil {
			return nil, err
		}
		out := make([]any, len(frames))
		for i, f := range frames {
			var jpeg any
			if f.JPEG != nil {
				jpeg = f.JPEG
			}
			out[i] = map[string]any{"displayId": f.DisplayID, "jpeg": jpeg, "width": f.Width, "height": f.Height}
		}
		return map[string]any{"frames": out}, nil
	case "rect":
		r, _ := m["rect"].(map[string]any)
		area := Rect{X: dec(r["x"]), Y: dec(r["y"]), W: dec(r["width"]), H: dec(r["height"])}
		jpeg, err := b.Native.Rect(area, num(m["maxSide"], 1280))
		if err != nil {
			return nil, err
		}
		return map[string]any{"jpeg": jpeg}, nil
	}
	return nil, fmt.Errorf("shell: no screen op %q", op)
}

func (b *Bridge) capture(arg any) (any, error) {
	m, _ := arg.(map[string]any)
	op := str(m["op"])
	switch op {
	case "window", "":
		png, err := b.Native.Window()
		if err != nil {
			return nil, err
		}
		// A rect is in the page's own points (webContents.capturePage takes CSS
		// pixels): the window's picture is cropped to it when one is asked for, and
		// fitted to maxWidth when a shot asks for one (as JPEG: a canvas is
		// photographic, and the daemon cannot re-encode it).
		if r, ok := m["rect"].(map[string]any); ok {
			png, err = cropPNG(png, Rect{X: dec(r["x"]), Y: dec(r["y"]), W: dec(r["width"]), H: dec(r["height"])})
			if err != nil {
				return nil, err
			}
		}
		if maxWidth := num(m["maxWidth"], 0); maxWidth > 0 {
			jpeg, w, h, err := shrinkPNG(png, maxWidth)
			if err != nil {
				return nil, err
			}
			return map[string]any{"jpeg": jpeg, "width": w, "height": h}, nil
		}
		w, h := 0, 0
		if cfg, _, err := image.DecodeConfig(bytes.NewReader(png)); err == nil {
			w, h = cfg.Width, cfg.Height
		}
		return map[string]any{"png": png, "width": w, "height": h}, nil
	}
	return nil, fmt.Errorf("shell: no capture op %q", op)
}

// input is the daemon's hand on this machine (windows-input.ts): whether input
// can land now, and one gesture onto a display.
func (b *Bridge) input(arg any) (any, error) {
	h, ok := b.Native.(Hand)
	if !ok {
		return nil, fmt.Errorf("shell: this app has no hand of its own here")
	}
	m, _ := arg.(map[string]any)
	switch op := str(m["op"]); op {
	case "state":
		st, err := h.InputState()
		if err != nil {
			return nil, err
		}
		return map[string]any{"locked": st.Locked, "desktop": st.Desktop}, nil
	case "gesture":
		f, _ := m["frame"].(map[string]any)
		g, _ := m["gesture"].(map[string]any)
		params, _ := g["params"].(map[string]any)
		frame := desk.Points{W: dec(f["width"]), H: dec(f["height"])}
		if err := h.InputGesture(str(m["display"]), frame, desk.Gesture{Method: str(g["method"]), Params: params}); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	default:
		return nil, fmt.Errorf("shell: no input op %q", op)
	}
}

// clipboard answers {op: "read"} with {text}, and {op: "write", text} with {}
// once the text is on the clipboard (the daemon's electron · clipboard on Windows).
func (b *Bridge) clipboard(arg any) (any, error) {
	c, ok := b.Native.(Clipboard)
	if !ok {
		return nil, fmt.Errorf("shell: this app answers no clipboard")
	}
	m, _ := arg.(map[string]any)
	switch op := str(m["op"]); op {
	case "read":
		text, err := c.ClipboardText()
		if err != nil {
			return nil, err
		}
		return map[string]any{"text": text}, nil
	case "write":
		text, ok := m["text"].(string)
		if !ok {
			return nil, fmt.Errorf("shell: a clipboard write needs its text")
		}
		if err := c.SetClipboardText(text); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	default:
		return nil, fmt.Errorf("shell: no clipboard op %q", op)
	}
}

// Event handles one of the daemon's events, reporting whether it was the shell's.
func (b *Bridge) Event(channel string, args []any) bool {
	name, ok := cutShell(channel)
	if !ok {
		return false
	}
	switch name {
	case "notify":
		m, _ := first(args).(map[string]any)
		n := Note{ID: str(m["id"]), Title: str(m["title"]), Body: str(m["body"]), Silent: m["silent"] == true}
		if n.ID == "" {
			return true
		}
		b.Native.Notify(n,
			func() { b.send("$shell:notification", n.ID, "click") },
			func(why string) { b.send("$shell:notification", n.ID, "failed", why) })
	case "notify-close":
		if id := str(first(args)); id != "" {
			b.Native.CloseNotification(id)
		}
	case "tray":
		m, ok := first(args).(map[string]any)
		if !ok {
			b.Native.SetTray(nil)
			return true
		}
		t := &Tray{Title: str(m["title"]), ToolTip: str(m["tooltip"]), Choose: func(i int) { b.send("$shell:tray-click", i) }}
		items, _ := m["items"].([]any)
		for _, it := range items {
			r, _ := it.(map[string]any)
			t.Rows = append(t.Rows, Row{Label: str(r["label"]), Separator: r["separator"] == true, Enabled: r["enabled"] == true})
		}
		b.Native.SetTray(t)
	case "focus":
		b.Native.Focus()
	case "relaunch":
		// Main quits right after: the app opens again once the daemon is gone (Relaunching).
		b.relaunch.Store(true)
	case "keep-awake":
		// Windows' daemon has no caffeinate (open.go).
		b.keepAwake(first(args))
	}
	return true
}

// Relaunching says the daemon asked to be started again (app.relaunch) before it went.
func (b *Bridge) Relaunching() bool { return b.relaunch.Load() }

// OpenURL hands a cookrew:// link to the daemon (Electron's app 'open-url').
func (b *Bridge) OpenURL(url string) { b.send("$shell:open-url", url) }

// SecondInstance tells the daemon another launch came, with its arguments (app 'second-instance').
func (b *Bridge) SecondInstance(argv []string) {
	a := make([]any, len(argv))
	for i, s := range argv {
		a[i] = s
	}
	b.send("$shell:second-instance", a)
}

// Power tells the daemon the system slept, woke, locked or unlocked (powerMonitor).
func (b *Bridge) Power(event string) { b.send("$shell:power", event) }

// Focused tells the daemon the window gained or lost the focus (the notifier stays quiet while it has it).
func (b *Bridge) Focused(on bool) {
	name := "blur"
	if on {
		name = "focus"
	}
	if b.Window != nil {
		b.Window("window", name, map[string]any{})
	}
}

func (b *Bridge) send(channel string, args ...any) {
	if b.Send != nil {
		b.Send(channel, args...)
	}
}

func cutShell(channel string) (string, bool) {
	const prefix = "$shell:"
	if len(channel) <= len(prefix) || channel[:len(prefix)] != prefix {
		return "", false
	}
	return channel[len(prefix):], true
}

func first(args []any) any {
	if len(args) == 0 {
		return nil
	}
	return args[0]
}

func str(v any) string {
	s, _ := v.(string)
	return s
}

// num is a JSON number from an ask's args, or fallback.
func num(v any, fallback int) int {
	if f, ok := v.(float64); ok && f > 0 {
		return int(f)
	}
	return fallback
}

// dec is a JSON number from an ask's args, zero when it is not one.
func dec(v any) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return 0
}

// cropPNG cuts r out of a PNG, in the picture's own pixels, and answers a PNG.
func cropPNG(src []byte, r Rect) ([]byte, error) {
	img, _, err := image.Decode(bytes.NewReader(src))
	if err != nil {
		return nil, err
	}
	b := img.Bounds()
	area := image.Rect(b.Min.X+int(r.X), b.Min.Y+int(r.Y), b.Min.X+int(r.X+r.W), b.Min.Y+int(r.Y+r.H)).Intersect(b)
	if area.Empty() {
		return nil, fmt.Errorf("shell: %v is outside the window", r)
	}
	sub, ok := img.(interface {
		SubImage(image.Rectangle) image.Image
	})
	if !ok {
		return nil, fmt.Errorf("shell: this picture cannot be cut")
	}
	var buf bytes.Buffer
	if err := pngEnc.Encode(&buf, sub.SubImage(area)); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

var pngEnc = png.Encoder{CompressionLevel: png.BestSpeed}

// shrinkPNG decodes a PNG, fits it to maxWidth across and answers a JPEG (a
// shot for the wall: SHOT_QUALITY's 78, at most SHOT_MAX_WIDTH's 860).
func shrinkPNG(src []byte, maxWidth int) ([]byte, int, int, error) {
	img, _, err := image.Decode(bytes.NewReader(src))
	if err != nil {
		return nil, 0, 0, err
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w > maxWidth {
		h = max(1, h*maxWidth/w)
		w = maxWidth
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		scaled := draw.CatmullRom
		scaled.Scale(dst, dst.Bounds(), img, b, draw.Src, nil)
		img = dst
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 78}); err != nil {
		return nil, 0, 0, err
	}
	return buf.Bytes(), w, h, nil
}

// m2 is one key of an ask's first argument, or nil.
func m2(args []any, key string) any {
	m, _ := first(args).(map[string]any)
	return m[key]
}

// grantWords is a grant as Electron's getMediaAccessStatus words it.
func grantWords(on bool) string {
	if on {
		return "granted"
	}
	return "denied"
}
