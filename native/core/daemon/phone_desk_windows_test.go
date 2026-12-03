//go:build windows && (amd64 || arm64)

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/desk"
	"github.com/cookrew/cookrew-app/native/core/desk/desktest"
	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// A PHONE SEES THIS PC AND DRIVES IT, THROUGH A REAL cookrewd (W5,
// native/WINDOWS.md). The test is both ends of it:
//
//   - the app: cookrewd's owner over the named pipe, answering its asks for the
//     screen and the hand with what the MyGo app answers them with (deskApp:
//     shell.DeskFrames, desk.Session, desk.Perform);
//   - the phone: this daemon's own pairing token on its phone server, as a
//     paired phone has it — the picker (/api/use/sources), a screen card, the
//     machine's switch and the card's control, and the card's cast over the
//     socket bridge (source.Remote, the console's own client).
//
// What is checked is what a person would see: the phone's frame shows the
// windows put up on the desktop, a tap on the frame lands on the window under
// it, text typed on the phone arrives in an edit control (Chinese and emoji
// too), keys and the wheel arrive as keys and the wheel, and nothing lands
// once the phone hands control back. It moves the real pointer and takes the
// keyboard: COOKREW_DESK_LIVE=1, alone on a desktop (W5's own CI job).
func TestAPhoneSeesAndDrivesThisPC(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	desktest.Live(t)
	// As the app does at its start (MyGo): every coordinate a physical pixel.
	desktest.PerMonitorAware()
	if st, err := desk.Session(); err != nil || st.Locked {
		t.Fatalf("the desktop is not the user's: %+v %v", st, err)
	}
	mons, err := desk.Monitors()
	if err != nil {
		t.Fatal(err)
	}
	mon, ok := desk.Pick(mons, "")
	if !ok {
		t.Fatal("no display")
	}

	repo, _ := filepath.Abs("../../..")
	if _, err := os.Stat(filepath.Join(repo, "out", "daemon", "index.js")); err != nil {
		t.Fatal("cookrewd is not built: npm run daemon:build")
	}
	base, err := os.MkdirTemp("", "crp-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	const port = 18803
	opts, err := Isolated(base, repo, port)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	var logs syncBuffer
	opts.Stdout, opts.Stderr = &logs, &logs
	app := &deskApp{}
	owner := source.NewOwner()
	b := &shell.Bridge{Native: app}
	opts.OnEvent = func(ch string, args []any) {
		if !b.Event(ch, args) {
			owner.Dispatch(ch, args)
		}
	}
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	var view *phoneView
	defer func() {
		d.Stop()
		select {
		case <-d.Exited():
		case <-time.After(30 * time.Second):
			t.Error("the daemon did not leave when its leash dropped")
		}
		if t.Failed() {
			t.Logf("the app was asked: %s", app.said())
			if view != nil {
				t.Logf("the phone's view: %s", view.said())
			}
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	owner.Link = d.Link
	b.Send, b.Window = d.Link.Send, d.Link.Window
	d.Link.SetAsk(b.Ask)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatalf("the daemon did not answer over the pipe: %v", err)
	}

	// Two windows of the test's own on the primary display: one painted a
	// colour, to be seen and tapped; one an edit control, to be typed into.
	target := desktest.Open(t, mon.Rect.X+80, mon.Rect.Y+120, 240, 160, 0x009020E0, false) // rgb(0xE0, 0x20, 0x90)
	pad := desktest.Open(t, mon.Rect.X+420, mon.Rect.Y+120, 380, 200, 0x00FFFFFF, true)
	targetColour := color.RGBA{0xE0, 0x20, 0x90, 0xff}

	// The phone: this daemon's own pairing token (pairing-token.ts), a paired phone's credential.
	token := pairingToken(ctx, t, filepath.Join(base, "home", ".cookrew"))
	c := api.NewConsole(func() string { return token })
	c.Enter(api.Scope{Base: "http://127.0.0.1:" + itoa(port)})
	for {
		probe, stop := context.WithTimeout(ctx, 2*time.Second)
		_, err := c.Bytes(probe, "/api/workspace")
		stop()
		var refused *api.HTTPError
		if err == nil || errors.As(err, &refused) {
			break // it answers, whatever it says
		}
		if ctx.Err() != nil {
			t.Fatalf("the phone server never answered: %v", err)
		}
		time.Sleep(200 * time.Millisecond)
	}
	phone := &source.Remote{API: c}

	// 1. The picker: this PC's display, pictured; one window cannot be shared on a PC.
	listed, err := phone.UseSources(ctx)
	if err != nil {
		t.Fatalf("the phone could not list this PC's screens: %v", err)
	}
	var list struct {
		State       string  `json:"state"`
		Message     *string `json:"message"`
		WindowsNote *string `json:"windowsNote"`
		Screens     []struct {
			ID    string  `json:"id"`
			Thumb *string `json:"thumb"`
		} `json:"screens"`
	}
	if err := json.Unmarshal(listed, &list); err != nil {
		t.Fatalf("the list is not JSON: %v: %s", err, listed)
	}
	if list.State != "ready" || len(list.Screens) == 0 || list.Screens[0].ID != "screen:main" {
		t.Fatalf("the picker does not offer this PC's display: %s", listed)
	}
	if th := list.Screens[0].Thumb; th == nil || !strings.HasPrefix(*th, "data:image/") {
		t.Errorf("the display is offered with no picture: %s", listed)
	}
	if list.WindowsNote == nil || !strings.Contains(*list.WindowsNote, "share the entire screen") {
		t.Errorf("the Windows tab does not say why it is empty: %s", listed)
	}

	// 2. A screen card of it.
	opened, err := phone.OpenUseSource(ctx, map[string]any{"source": "screen:main"})
	if err != nil {
		t.Fatal(err)
	}
	var card struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
		Card  struct {
			ID string `json:"id"`
		} `json:"card"`
	}
	if json.Unmarshal(opened, &card) != nil || !card.OK || card.Card.ID == "" {
		t.Fatalf("no card was made of the display: %s", opened)
	}

	// 3. Nobody at the PC has turned remote control on: the phone may watch, not drive.
	if said := control(ctx, t, phone, card.Card.ID, true); !strings.Contains(said, "Remote control of this PC is off") {
		t.Fatalf("control was not refused for the switch: %q", said)
	}

	// 4. Someone at the PC turns it on (the ⋯ menu: the app asks them first, and they say yes).
	if err := owner.SetRemoteSwitch(ctx, true); err != nil {
		t.Fatalf("the switch did not turn on: %v", err)
	}
	if !app.wasAsked("Turn on remote control of this PC?") {
		t.Errorf("the switch turned on without asking the person at the PC: %s", app.said())
	}

	// 5. The phone takes control of the card.
	if said := control(ctx, t, phone, card.Card.ID, true); said != "" {
		t.Fatalf("the phone could not take control: %s", said)
	}

	// 6. The cast: the phone is shown the screen, and told it may drive.
	view = openPhoneView(phone, card.Card.ID)
	defer view.line.Close()
	view.until(t, "a live frame it may drive", 90*time.Second, func(v *phoneView) bool {
		return v.jpeg != nil && v.hasRev && v.status["state"] == "live" && v.status["input"] == true
	})
	frame := view.picture(t)
	desktest.Keep(t, "phone-1-the-frame-the-phone-was-shown", frame)
	fw, fh := frame.Bounds().Dx(), frame.Bounds().Dy()
	// A point of the display, in the frame the phone was shown of it.
	onFrame := func(x, y int) (float64, float64) {
		return float64(x-mon.Rect.X) * float64(fw) / float64(mon.Rect.W), float64(y-mon.Rect.Y) * float64(fh) / float64(mon.Rect.H)
	}
	tx, ty, tw, th := target.Rect()
	if fx, fy := onFrame(tx+tw/2, ty+th/2); !desktest.Near(frame.At(int(fx), int(fy)), targetColour, 40) {
		t.Errorf("the phone's frame shows %v where the window is, not its colour %v (frame %dx%d, display %+v)", frame.At(int(fx), int(fy)), targetColour, fw, fh, mon.Rect)
	}

	// 7. A tap on the window, in the frame: it lands on the window, where the frame says.
	x, y := onFrame(tx+100, ty+50)
	view.send(map[string]any{"t": "tap", "x": x, "y": y}, true)
	down := target.Await(t, "the phone's tap", func(h desktest.Heard) bool { return h.Msg == desktest.LButtonDown })
	if cx, cy := down.Client(); abs(cx-100) > 1 || abs(cy-50) > 1 {
		t.Errorf("the phone's tap pressed at %d,%d in the window, not 100,50", cx, cy)
	}
	target.Await(t, "the tap's release", func(h desktest.Heard) bool { return h.Msg == desktest.LButtonUp })

	// 8. The wheel: a page's 100 pixels down is two notches down.
	view.send(map[string]any{"t": "wheel", "x": x, "y": y, "dy": 100}, true)
	if turn := target.Await(t, "the phone's wheel", func(h desktest.Heard) bool { return h.Msg == desktest.MouseWheel }).Wheel(); turn != -240 {
		t.Errorf("the wheel turned %d, not -240 (two notches down)", turn)
	}

	// 9. Into the edit control: a tap gives it the keyboard, and what the phone types arrives.
	px, py, _, _ := pad.Rect()
	x, y = onFrame(px+40, py+40)
	view.send(map[string]any{"t": "tap", "x": x, "y": y}, true)
	time.Sleep(300 * time.Millisecond)
	view.send(map[string]any{"t": "text", "text": "Hé 世界 😀 ok"}, false)
	pad.WaitText(t, "Hé 世界 😀 ok")
	view.send(map[string]any{"t": "key", "key": "Backspace", "code": "Backspace"}, false)
	pad.WaitText(t, "Hé 世界 😀 o")
	view.send(map[string]any{"t": "key", "key": "Enter", "code": "Enter"}, false)
	view.send(map[string]any{"t": "text", "text": "κ"}, false)
	pad.WaitText(t, "Hé 世界 😀 o\r\nκ")
	view.until(t, "a frame after the typing", 10*time.Second, func(v *phoneView) bool { return v.seq > v.shownSeq })
	desktest.Keep(t, "phone-2-after-the-phone-typed", view.picture(t))
	if failed := app.failures(); len(failed) > 0 {
		t.Errorf("the app refused gestures it was sent: %v", failed)
	}

	// 10. The phone hands control back: it is told, and a tap it sends anyway lands nowhere.
	if said := control(ctx, t, phone, card.Card.ID, false); said != "" {
		t.Fatalf("control was not handed back: %s", said)
	}
	view.until(t, "that it may no longer drive", 20*time.Second, func(v *phoneView) bool { return v.status["input"] == false })
	target.Drain()
	x, y = onFrame(tx+60, ty+60)
	view.send(map[string]any{"t": "tap", "x": x, "y": y}, true)
	target.Never(t, "a tap from a phone that gave control back", 2*time.Second, func(h desktest.Heard) bool { return h.Msg == desktest.LButtonDown })
}

// pairingToken is the daemon's own pairing token in its cookrew home, once
// the daemon has written it.
func pairingToken(ctx context.Context, t *testing.T, home string) string {
	t.Helper()
	ctx, stop := context.WithTimeout(ctx, time.Minute)
	defer stop()
	for {
		raw, err := os.ReadFile(filepath.Join(home, "pairing-token"))
		if token := string(bytes.TrimSpace(raw)); err == nil && token != "" {
			return token
		}
		if ctx.Err() != nil {
			var names []string
			if entries, err := os.ReadDir(home); err == nil {
				for _, e := range entries {
					names = append(names, e.Name())
				}
			}
			t.Fatalf("the daemon wrote no pairing token in %s (it holds: %s): %v", home, strings.Join(names, ", "), err)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// control asks for a card's control (on) or hands it back: "" when it is
// done, else the refusal as the phone reads it.
func control(ctx context.Context, t *testing.T, phone *source.Remote, card string, on bool) string {
	t.Helper()
	raw, err := phone.RemoteCardControl(ctx, card, on)
	if err != nil {
		t.Fatal(err)
	}
	var a struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &a); err != nil {
		t.Fatalf("the answer is not JSON: %v: %s", err, raw)
	}
	if a.OK {
		return ""
	}
	if a.Error == "" {
		return string(raw)
	}
	return a.Error
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

// deskApp is the MyGo app as cookrewd's owner on this PC, as far as the
// screen and the hand go, answering with what the app answers with: its
// frames are shell.DeskFrames (native/shell_capture_windows.go), its hand
// desk.Session and desk.Perform (native/shell_input.go). Its displays are the
// monitors: MyGo's are in DIPs, and at the runner's 100% a DIP is a pixel. The
// rest is e2eNative's; its dialogs are answered by someone at the PC who says
// yes to turning remote control on.
type deskApp struct {
	e2eNative
	mu       sync.Mutex
	asked    []string
	gestures []string
	failed   []string
}

func (a *deskApp) Displays() []shell.Display {
	mons, err := desk.Monitors()
	if err != nil {
		return nil
	}
	out := make([]shell.Display, 0, len(mons))
	for _, m := range mons {
		out = append(out, shell.Display{ID: m.ID, X: float64(m.Rect.X), Y: float64(m.Rect.Y), W: float64(m.Rect.W), H: float64(m.Rect.H), ScaleFactor: 1, Primary: m.Primary})
	}
	return out
}

func (a *deskApp) Frames(maxSide int) ([]shell.Frame, error) {
	return shell.DeskFrames(a.Displays(), maxSide)
}

func (a *deskApp) InputState() (desk.State, error) { return desk.Session() }

func (a *deskApp) InputGesture(display string, frame desk.Points, g desk.Gesture) error {
	err := desk.Perform(display, frame, g)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.gestures = append(a.gestures, g.Method)
	if err != nil {
		a.failed = append(a.failed, g.Method+": "+err.Error())
	}
	return err
}

func (a *deskApp) Message(m shell.Message) (int, error) {
	a.mu.Lock()
	a.asked = append(a.asked, strings.TrimSpace(m.Title+" "+m.Text))
	a.mu.Unlock()
	if len(m.Buttons) > 0 && m.Buttons[0] == "Turn on" {
		return 0, nil
	}
	return m.Default, nil
}

func (a *deskApp) wasAsked(question string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, q := range a.asked {
		if strings.Contains(q, question) {
			return true
		}
	}
	return false
}

func (a *deskApp) failures() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.failed...)
}

func (a *deskApp) said() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return "dialogs " + strings.Join(a.asked, " | ") + "; gestures " + strings.Join(a.gestures, ", ") + "; refused " + strings.Join(a.failed, " | ")
}

// phoneView is a phone's view of a card's cast, as a phone's page keeps it
// (browser-stream.ts; app/cast.go · castView): it reads the stream, says each
// frame was painted (the cast is paced by it), and binds what it sends to the
// viewport's revision, a pointer's to the frame it was aimed at. The stream's
// messages are read on a goroutine of the view's own, in order.
type phoneView struct {
	line source.CastLine

	mu       sync.Mutex
	rev      int
	hasRev   bool
	seq      int
	shownSeq int
	jpeg     []byte
	status   map[string]any
	errs     []string
	closed   bool
}

func openPhoneView(phone *source.Remote, card string) *phoneView {
	v := &phoneView{}
	msgs := make(chan map[string]any, 512)
	v.line = phone.OpenCast(card, source.CastHandlers{
		OnMessage: func(m map[string]any) { msgs <- m },
		OnClose: func() {
			v.mu.Lock()
			v.closed = true
			v.mu.Unlock()
		},
	})
	go func() {
		for m := range msgs {
			v.take(m)
		}
	}()
	return v
}

func (v *phoneView) take(m map[string]any) {
	painted := -1
	v.mu.Lock()
	switch m["t"] {
	case "ready", "viewport-state":
		if r, ok := m["revision"].(float64); ok {
			v.rev, v.hasRev = int(r), true
		}
	case "frame", "same":
		seq, ok := m["seq"].(float64)
		if ok {
			painted = int(seq)
			if b, isJPEG := m["jpeg"].([]byte); isJPEG && len(b) > 0 {
				v.jpeg, v.seq = b, int(seq)
			} else if m["t"] == "same" {
				v.seq = int(seq)
			}
		}
		if r, ok := m["revision"].(float64); ok {
			v.rev, v.hasRev = int(r), true
		} else if meta, ok := m["meta"].(map[string]any); ok {
			if r, ok := meta["revision"].(float64); ok {
				v.rev, v.hasRev = int(r), true
			}
		}
	case "status":
		v.status = m
	case "error":
		msg, _ := m["msg"].(string)
		v.errs = append(v.errs, msg)
	}
	v.mu.Unlock()
	if painted >= 0 {
		v.line.Send(map[string]any{"t": "painted", "seq": painted})
	}
}

// send is one of the phone's inputs, bound as a phone binds it.
func (v *phoneView) send(msg map[string]any, pointer bool) {
	v.mu.Lock()
	msg["revision"] = v.rev
	if pointer {
		msg["frameSeq"] = v.seq
	}
	v.mu.Unlock()
	v.line.Send(msg)
}

// until waits for the view to hold what ok says.
func (v *phoneView) until(t *testing.T, what string, within time.Duration, ok func(*phoneView) bool) {
	t.Helper()
	deadline := time.Now().Add(within)
	for {
		v.mu.Lock()
		done, closed := ok(v), v.closed
		v.mu.Unlock()
		if done {
			return
		}
		if closed || time.Now().After(deadline) {
			t.Fatalf("the phone never saw %s: %s", what, v.said())
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// picture is the last frame the phone was shown.
func (v *phoneView) picture(t *testing.T) image.Image {
	t.Helper()
	v.mu.Lock()
	b, seq := v.jpeg, v.seq
	v.shownSeq = seq
	v.mu.Unlock()
	img, err := jpeg.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatalf("the phone's frame %d is not a picture: %v", seq, err)
	}
	return img
}

func (v *phoneView) said() string {
	v.mu.Lock()
	defer v.mu.Unlock()
	status, _ := json.Marshal(v.status)
	return "status " + string(status) + "; revision " + strconv.Itoa(v.rev) + "; frame " + strconv.Itoa(v.seq) + "; errors " + strings.Join(v.errs, " | ")
}
