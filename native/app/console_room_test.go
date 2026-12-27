package app

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// consoleSandbox is @mira's sandbox as the room's door answers a member: the
// fixture's workspace for a canvas read (behind the pass and the proof), every
// call kept with its credentials.
type consoleSandbox struct {
	mu    sync.Mutex
	asked []string
	said  []string
}

func (s *consoleSandbox) seen() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.asked, "\n")
}

func newConsoleSandbox(t *testing.T, refuse bool) (*consoleSandbox, string) {
	fx := loadFixture(t)
	inner := guestMachine(t, fx, nil)
	sb := &consoleSandbox{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sb.mu.Lock()
		sb.asked = append(sb.asked, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization")+" proof="+map[bool]string{true: "yes", false: "no"}[strings.Count(r.Header.Get(console.GuestProofHeader), ".") == 2])
		sb.mu.Unlock()
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer pass-") || r.Header.Get(console.GuestProofHeader) == "" {
			http.Error(w, `{"error":"This room is for its members."}`, 401)
			return
		}
		if !consoleGuestRoute(r.Method, strings.TrimPrefix(r.URL.RequestURI(), "/")) {
			// Not one of the room's guest routes, query included: the relay says not found.
			http.Error(w, `{"error":"not_found"}`, 404)
			return
		}
		if refuse {
			// A sandbox from before members read the canvas: the room's door says no.
			http.Error(w, `{"error":"A guest pass opens this computer’s room and nothing else."}`, 403)
			return
		}
		if r.URL.Path == "/api/room/messages" && r.Method == "POST" {
			b := make([]byte, 512)
			n, _ := r.Body.Read(b)
			sb.mu.Lock()
			sb.said = append(sb.said, string(b[:n]))
			sb.mu.Unlock()
			w.WriteHeader(201)
			w.Write([]byte(`{"message":{"id":9,"at":1,"author":{"username":"drej","role":"guest"},"text":"ok"}}`))
			return
		}
		out := r.Clone(r.Context())
		out.URL.Scheme, out.URL.Host, out.Host, out.RequestURI = "http", strings.TrimPrefix(inner.URL, "http://"), "", ""
		res, err := http.DefaultTransport.RoundTrip(out)
		if err != nil {
			w.WriteHeader(502)
			return
		}
		defer res.Body.Close()
		for k, v := range res.Header {
			w.Header()[k] = v
		}
		w.WriteHeader(res.StatusCode)
		buf := make([]byte, 32<<10)
		for {
			n, err := res.Body.Read(buf)
			if n > 0 {
				w.Write(buf[:n])
				w.(http.Flusher).Flush()
			}
			if err != nil {
				return
			}
		}
	}))
	t.Cleanup(srv.Close)
	return sb, srv.URL
}

// consoleGuestRoute is shared/room-guest-routes.ts · isGuestRoute, for the routes a
// member's app asks: the room's own and its canvas read, each with only the query it takes.
var consoleGuestRoutes = []*regexp.Regexp{
	regexp.MustCompile(`^api/room(?:/messages|/stream)?(?:\?[A-Za-z0-9_=&.%-]{0,200})?$`),
	regexp.MustCompile(`^api/workspaces?$`),
	regexp.MustCompile(`^api/activity$`),
	regexp.MustCompile(`^api/events(?:\?boot=[A-Za-z0-9_-]{1,64})?$`),
	regexp.MustCompile(`^api/fleet/stream$`),
	regexp.MustCompile(`^api/terminal/[A-Za-z0-9_-]{1,128}/.*$`),
}

func consoleGuestRoute(method, route string) bool {
	if method != "GET" && !(method == "POST" && strings.HasPrefix(route, "api/room/messages")) {
		return false
	}
	for _, re := range consoleGuestRoutes {
		if re.MatchString(route) {
			return true
		}
	}
	return false
}

// An invited member on the console: the shared sandbox's notice offers OPEN;
// the room then stands as the owner's app (its Agents view on the room's
// workspace), each call down the relay with this page's guest pass and a
// proof; the box asks the room's agent through the room and never types into
// a terminal; the room's devices step is this page's Devices level again.
func TestConsoleMemberOpensTheRoomAsTheOwnersApp(t *testing.T) {
	d := p8Load(t)
	id, _ := d.Rooms[0]["deviceId"].(string)
	reg := consoletest.NewRegistry(t)
	reg.Desktops, reg.Rooms = d.Desktops, d.Rooms
	sb, sbURL := newConsoleSandbox(t, false)
	reg.Macs[id] = sbURL
	p := p8ConsoleWith(t, d, reg, console.Route{Kind: "devices", SelectedSandbox: id})
	p.until(t, "the room's OPEN", func() bool { return p.tt.HasText("OPEN") })
	p.click(t, "Open @mira’s room")
	p.until(t, "the room's app", func() bool {
		r := p.app.room
		return r != nil && r.st != nil && r.st.Workspace != nil && r.st.localMachine() != nil && r.st.localMachine().Snapshot != nil
	})
	st := p.app.room.st
	if st.stop != StopAgents || st.member == nil || st.member.owner != "mira" {
		t.Fatalf("the room's app at %v, member %+v", st.stop, st.member)
	}
	if n := strings.Count(sb.seen(), "GET /api/workspace Bearer "); n != 1 {
		t.Fatalf("the store did not reuse the canvas from its probe: %d reads", n)
	}
	if !strings.Contains(sb.seen(), "GET /api/workspace Bearer pass-"+id+" proof=yes") {
		t.Fatalf("the canvas was not read with the member's pass and proof:\n%s", sb.seen())
	}
	if dir := os.Getenv("COOKREW_SHOT_DIR"); dir != "" {
		for i := 0; i < 30; i++ {
			p.settle()
		}
		writePNG(t, filepath.Join(dir, "console-member-room.png"), p.tt.Image())
	}
	// The box: words to the room's agent, through the room.
	var agent string
	for _, n := range st.Workspace.Nodes {
		if n.Kind == "terminal" {
			agent = n.ID
			break
		}
	}
	*st.promptDraft(agent) = "ship it"
	st.promptSubmit(agent, nil)
	p.until(t, "the ask said in the room", func() bool {
		sb.mu.Lock()
		defer sb.mu.Unlock()
		return len(sb.said) == 1
	})
	if !strings.Contains(sb.said[0], `"@agent ship it"`) {
		t.Fatalf("said %q", sb.said)
	}
	if seen := sb.seen(); strings.Contains(seen, "/raw") || strings.Contains(seen, "/input") {
		t.Fatalf("a terminal was typed into:\n%s", seen)
	}
	// Out by the room's devices step.
	st.goStop(StopDevices)
	p.settle()
	if p.app.room != nil {
		t.Fatal("still in the room after its devices step")
	}
}

// A sandbox, relay or registry from before members read the canvas: the notice says so, and nothing else changes.
func TestConsoleMemberRoomRefusedSaysSo(t *testing.T) {
	d := p8Load(t)
	id, _ := d.Rooms[0]["deviceId"].(string)
	reg := consoletest.NewRegistry(t)
	reg.Desktops, reg.Rooms = d.Desktops, d.Rooms
	_, sbURL := newConsoleSandbox(t, true)
	reg.Macs[id] = sbURL
	p := p8ConsoleWith(t, d, reg, console.Route{Kind: "devices", SelectedSandbox: id})
	p.until(t, "the room's OPEN", func() bool { return p.tt.HasText("OPEN") })
	p.click(t, "Open @mira’s room")
	p.until(t, "the refusal said", func() bool { return p.tt.HasText(consoleRoomRefused) })
	if p.app.room.st != nil {
		t.Fatal("an app stood on a refused room")
	}
}

// An invite's Open lands on the room itself: the joined sandbox's room opens without a second OPEN.
func TestConsoleInviteOpenEntersTheRoom(t *testing.T) {
	d := p8Load(t)
	id, _ := d.Rooms[0]["deviceId"].(string)
	reg := consoletest.NewRegistry(t)
	reg.Desktops, reg.Rooms = d.Desktops, d.Rooms
	_, sbURL := newConsoleSandbox(t, false)
	reg.Macs[id] = sbURL
	p := p8ConsoleWith(t, d, reg, console.Route{Kind: "devices", SelectedSandbox: id})
	p.app.p4Sel.enter = id // what the invite page's Open leaves for the devices page
	p.until(t, "the room's app, no second OPEN", func() bool {
		r := p.app.room
		return r != nil && r.st != nil && r.st.member != nil && r.st.member.owner == "mira"
	})
	if p.app.p4Sel.enter != "" {
		t.Fatal("the room would open again on every frame")
	}
}

// SHARED WITH YOU ON THE LANDING PAGE (L440, QA 12-20): a member with no machine of their own lands
// on "No machines yet", which has no Room panel; the room shared with them stands there, and a
// press opens the member's view of it.
func TestConsoleLandingListsRoomsSharedWithYou(t *testing.T) {
	d := p8Load(t)
	id, _ := d.Rooms[0]["deviceId"].(string)
	reg := consoletest.NewRegistry(t)
	reg.Rooms = d.Rooms
	reg.Desktops = []map[string]any{} // no machine of its own
	_, sbURL := newConsoleSandbox(t, false)
	reg.Macs[id] = sbURL
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}
	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("A workspace for people and AI agents to make ideas real.") })
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the landing's Shared with you", func() bool { return p.tt.HasText("SHARED WITH YOU") })
	if !p.tt.HasText("No machines yet") && !p.tt.HasText("＋ New device") {
		t.Fatalf("not the landing page: %q", p.tt.Texts())
	}
	if dir := os.Getenv("COOKREW_SHOT_DIR"); dir != "" {
		writePNG(t, filepath.Join(dir, "console-landing-shared.png"), p.tt.Image())
	}
	p.click(t, "Open @mira’s room")
	p.until(t, "the room's app", func() bool {
		r := p.app.room
		return r != nil && r.st != nil && r.st.member != nil && r.st.member.owner == "mira"
	})
}

// The landing card leaves out the room the address names: its notice already offers OPEN (QA 0.8.195).
func TestConsoleLandingSharedSkipsTheSelectedRoom(t *testing.T) {
	a := &ConsoleApp{}
	a.devices.p7Devices.rows = []source.RoomRow{
		{DeviceID: "sbx-1", Owner: "qa-a", State: "open", Role: "member"},
		{DeviceID: "sbx-2", Owner: "mira", State: "open", Role: "member"},
	}
	if got := a.consoleLandingShared("sbx-1"); len(got) != 1 || got[0].DeviceID != "sbx-2" {
		t.Fatalf("with the address on sbx-1: %+v", got)
	}
	if got := a.consoleLandingShared(""); len(got) != 2 {
		t.Fatalf("with no address: %+v", got)
	}
}
