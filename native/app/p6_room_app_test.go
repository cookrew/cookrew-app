package app

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// roomDesk is the member's desktop: the rooms answered as the P6 fixture says,
// and main's room door carried to a fake sandbox serving the room's workspace
// (main/room/room-guest-door.ts and the relay have their own tests).
type roomDesk struct {
	*p6RoomSource
	srv   string
	mu    sync.Mutex
	asked []string
	sent  []string
}

func (d *roomDesk) RoomDoor() http.RoundTripper { return roomRewrite{d} }

func (d *roomDesk) ChatSend(_ context.Context, _ string, text string) (source.ChatAnswer[source.RoomMessage], error) {
	d.mu.Lock()
	d.sent = append(d.sent, text)
	d.mu.Unlock()
	return p6Ok(source.RoomMessage{ID: 100, Author: source.RoomAuthor{Username: "drej", Role: "guest"}, Text: text}), nil
}

func (d *roomDesk) seen() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return strings.Join(d.asked, "\n")
}

type roomRewrite struct{ d *roomDesk }

func (r roomRewrite) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme != source.RoomScheme {
		return nil, fmt.Errorf("off the room's door: %s", req.URL)
	}
	_, route, _ := strings.Cut(req.URL.Path, "/@mira")
	r.d.mu.Lock()
	r.d.asked = append(r.d.asked, req.Method+" "+req.URL.Host+" "+route)
	r.d.mu.Unlock()
	// The transcript, as the sandbox's stream routes answer it (the fixture's, as the desk's own source reads it).
	if id, leaf, ok := strings.Cut(strings.TrimPrefix(route, "/api/terminal/"), "/stream"); ok && strings.HasPrefix(route, "/api/terminal/") {
		var body []byte
		var err error
		if leaf == "/open" {
			body, err = r.d.accountSource.StreamOpen(req.Context(), id)
		} else if leaf == "" && req.URL.Query().Get("limit") != "" {
			body, err = r.d.accountSource.StreamBlocks(req.Context(), id, source.Cursor{Limit: 20})
		}
		if body != nil && err == nil {
			return &http.Response{StatusCode: 200, Status: "200 OK", Header: http.Header{"Content-Type": {"application/json"}},
				Body: io.NopCloser(bytes.NewReader(body)), ContentLength: int64(len(body)), Request: req}, nil
		}
	}
	out := req.Clone(req.Context())
	u := r.d.srv + route
	if req.URL.RawQuery != "" {
		u += "?" + req.URL.RawQuery
	}
	out.URL, _ = out.URL.Parse(u)
	out.Host, out.RequestURI = "", ""
	return http.DefaultTransport.RoundTrip(out)
}

// A member opens @mira's room: the room's workspace drawn by this app's own
// Agents view (not a second, smaller room page), the title line naming the
// room; the box's words go to the room's agent through the room; no key ever
// reaches the terminal; the title line's outermost step leaves the room.
func TestP6MemberRoomIsTheOwnersApp(t *testing.T) {
	fx := loadFixture(t)
	updates := make(chan func(), 256)
	desk := &roomDesk{p6RoomSource: &p6RoomSource{p2DeskSource: p2DeskSource{accountSource: &accountSource{fx: fx}}, fx: p6LoadRooms(t)}}
	desk.srv = guestMachine(t, fx, nil).URL
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopDevices, src: desk, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.p6.faceAt = func() float64 { return 0 }
	view := ui.NewTester(s.View, 1180, 760)
	wait := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.After(8 * testSlow * time.Second)
		for !ready() {
			select {
			case fn := <-updates:
				fn()
				view.Frame()
			case <-time.After(20 * time.Millisecond):
				view.Frame()
			case <-deadline:
				t.Fatalf("waiting for %s: %q\nthe sandbox was asked:\n%s", what, view.Texts(), desk.seen())
			}
		}
	}
	var row source.RoomRow
	for _, one := range desk.fx.Rooms {
		if one.Role == "member" {
			row = one
		}
	}
	s.p7MemberPlaceOpen(row)
	view.Frame()
	wait("the room's app", func() bool {
		a := s.p6.roomApp
		return a != nil && a.st != nil && a.st.Workspace != nil && len(a.st.Workspace.Nodes) > 0 && a.st.stop == StopAgents
	})
	st := s.p6.roomApp.st
	// Its Agents view is drawn from the room's fleet feed, as the owner's is.
	wait("the room's fleet", func() bool { m := st.localMachine(); return m != nil && m.Snapshot != nil })
	if st.member == nil || st.member.owner != "mira" {
		t.Fatalf("the room's app is no member's: %+v", st.member)
	}
	if !strings.Contains(desk.seen(), "GET mira-sandbox /api/workspace") {
		t.Fatalf("the room's workspace was not read through its door:\n%s", desk.seen())
	}
	// The probe's canvas is the app's first: the sandbox is asked for it once, not twice.
	if n := strings.Count(desk.seen()+"\n", "GET mira-sandbox /api/workspace\n"); n != 1 {
		t.Fatalf("the room's canvas was read %d times:\n%s", n, desk.seen())
	}
	if in := s.p7Inside; in == nil || in.device != "@mira’s sandbox" {
		t.Fatalf("title line %+v", in)
	}
	// COOKREW_SHOT_DIR=<dir>: the member's room as drawn, kept for a person to look at.
	if dir := os.Getenv("COOKREW_SHOT_DIR"); dir != "" {
		settle := time.After(1500 * time.Millisecond)
		for done := false; !done; {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(30 * time.Millisecond):
			case <-settle:
				done = true
			}
			view.Frame()
		}
		p6RoomShot(t, filepath.Join(dir, "member-room-app.png"), view.Image())
		shoot := func(name string) {
			settle := time.After(800 * time.Millisecond)
			for done := false; !done; {
				select {
				case fn := <-updates:
					fn()
				case <-time.After(30 * time.Millisecond):
				case <-settle:
					done = true
				}
				view.Frame()
			}
			p6RoomShot(t, filepath.Join(dir, name), view.Image())
		}
		st.goStop(StopArtifacts)
		shoot("member-room-artifacts.png")
		st.goStop(StopAgents)
		var planner string
		for _, n := range st.Workspace.Nodes {
			if n.Kind == "terminal" && planner == "" {
				planner = n.ID
			}
		}
		st.openFull(planner)
		shoot("member-room-full.png")
		st.openFull("")
		shoot("member-room-back.png")
	}
	// The old member page (its own head and lede) is not what is drawn.
	if view.HasText(p7RoomCopy.MemberLede("mira")) {
		t.Fatal("the member's own room page was drawn, not the owner's app")
	}

	// A key at a card goes nowhere: LIVE is read, not driven.
	var agent string
	for _, n := range st.Workspace.Nodes {
		if n.Kind == "terminal" {
			agent = n.ID
			break
		}
	}
	refused := make(chan error, 1)
	st.typeKeysThen(agent, "rm -rf /\r", func(err error) { refused <- err })
	if err := <-refused; err != errMemberKeys {
		t.Fatalf("a member's key was not refused: %v", err)
	}
	// The box: words to the room's agent, as an ask through the room.
	*st.promptDraft(agent) = "ship the notes"
	st.promptSubmit(agent, nil)
	wait("the ask said in the room", func() bool {
		desk.mu.Lock()
		defer desk.mu.Unlock()
		return len(desk.sent) == 1
	})
	if desk.sent[0] != "@agent ship the notes" || *st.promptDraft(agent) != "" {
		t.Fatalf("said %q, box %q", desk.sent, *st.promptDraft(agent))
	}
	if strings.Contains(desk.seen(), "/raw") || strings.Contains(desk.seen(), "/input") {
		t.Fatalf("a terminal was typed into:\n%s", desk.seen())
	}

	// Out: the title line's device step leaves the room, and its app stops.
	s.p7GuestCommand("device")
	view.Frame()
	if s.p7MemberPlace() != nil || s.p6.roomApp != nil || s.p7Inside != nil {
		t.Fatalf("still in the room: %v %v %+v", s.p7MemberPlace() != nil, s.p6.roomApp != nil, s.p7Inside)
	}
	if st.ctx.Err() == nil {
		t.Fatal("the room's app kept running after leaving")
	}
}

// A refusal (the owner keeps the agent to itself: collaboration off) brings
// the words back into the box, with the room's own sentence for why.
func TestP6MemberRoomRefusedAsk(t *testing.T) {
	st := &Store{member: &roomMember{owner: "mira", say: func(_ string, done func(string)) { done("agent_owner_only") }}}
	*st.promptDraft("t1") = "fix it"
	st.promptSubmit("t1", nil)
	if *st.promptDraft("t1") != "fix it" || st.pr.err == "" {
		t.Fatalf("box %q, said %q", *st.promptDraft("t1"), st.pr.err)
	}
}

func TestP6MemberAskNamesTheAgentOnce(t *testing.T) {
	for in, want := range map[string]string{"hello": "@agent hello", "@agent hello": "@agent hello", "please @Agent look": "please @Agent look"} {
		if got := memberAsk(in); got != want {
			t.Fatalf("memberAsk(%q) = %q, want %q", in, got, want)
		}
	}
}

// p6RoomShot writes one frame as a PNG.
func p6RoomShot(t *testing.T, file string, img image.Image) {
	t.Helper()
	f, err := os.Create(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
}

// COOKREW_SHOT_DIR=<dir>: the member's room as it was drawn before (no room door: P6's own page), to compare.
func TestP6MemberRoomShotBefore(t *testing.T) {
	dir := os.Getenv("COOKREW_SHOT_DIR")
	if dir == "" {
		t.Skip("set COOKREW_SHOT_DIR")
	}
	fx := loadFixture(t)
	src := &p6RoomSource{p2DeskSource: p2DeskSource{accountSource: &accountSource{fx: fx}}, fx: p6LoadRooms(t)}
	updates := make(chan func(), 256)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopDevices, src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.p6.faceAt = func() float64 { return 0 }
	view := ui.NewTester(s.View, 1180, 760)
	for _, one := range src.fx.Rooms {
		if one.Role == "member" {
			s.p7MemberPlaceOpen(one)
		}
	}
	deadline := time.After(3 * time.Second)
	for done := false; !done; {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(30 * time.Millisecond):
		case <-deadline:
			done = true
		}
		view.Frame()
	}
	p6RoomShot(t, filepath.Join(dir, "member-room-before.png"), view.Image())
}

// A relay, registry or sandbox from before members read the room's canvas
// refuses it: the member keeps P6's own room page (chat, notes, browsers), and
// the canvas is asked again a minute later, never a page that waits forever.
func TestP6MemberRoomRefusedKeepsTheRoomPage(t *testing.T) {
	fx := loadFixture(t)
	updates := make(chan func(), 256)
	desk := &roomDesk{p6RoomSource: &p6RoomSource{p2DeskSource: p2DeskSource{accountSource: &accountSource{fx: fx}}, fx: p6LoadRooms(t)}}
	// The old relay's answer to a member's canvas read: not there.
	desk.srv = httptest.NewServer(http.NotFoundHandler()).URL
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopDevices, src: desk, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.p6.faceAt = func() float64 { return 0 }
	view := ui.NewTester(s.View, 1180, 760)
	for _, one := range desk.fx.Rooms {
		if one.Role == "member" {
			s.p7MemberPlaceOpen(one)
		}
	}
	deadline := time.After(8 * testSlow * time.Second)
	for s.p6.roomApp == nil || s.p6.roomApp.state != "refused" {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		case <-deadline:
			t.Fatalf("the probe never ended: %+v", s.p6.roomApp)
		}
		view.Frame()
	}
	view.Frame()
	if s.p6.roomApp.st != nil || !view.HasText("Message the room") && !view.HasText(p7RoomCopy.MemberHint) {
		t.Fatalf("not P6's room page: %q", view.Texts())
	}
	// A minute on, it is asked again.
	s.p6.roomApp.at = time.Now().Add(-2 * p6RoomProbeAgain)
	view.Frame()
	if s.p6.roomApp.state != "probing" {
		t.Fatalf("not asked again: %s", s.p6.roomApp.state)
	}
}
