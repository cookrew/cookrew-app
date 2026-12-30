package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The shell's state (M16): what the ⋯ menu's switches say, the event toasts,
// the doors that moved, the terminals' login, the crash, and the workspaces in
// the order they were last stood in (the wall's recency). Each part is read
// once when the store runs and kept by its pushes; a part the source cannot
// read stays nil and its row or card is not drawn, as in the renderer.
type shellState struct {
	// chatTour is "done" once the new Agents page's tour was seen (agents_chat_tour.go).
	chatTour  string
	update    *UpdateStatus
	upd       shellUpdate // the shell's installer's side of it (update_install.go)
	telemetry *source.TelemetryStatus
	// notify is on, off or not decided (nil); notifyKnown says whether the source has the switch at all.
	notify      *bool
	notifyKnown bool
	// sounds and light are this device's own (chime-sound.ts, fold-light.ts: localStorage there).
	soundsOff bool
	// titleMode is the transcript's titles: "" or "conclusion", or "precise" (p2_full_more.go).
	titleMode string
	light     string
	later     string // the old-login card's LATER, by server start

	toasts   []*eventToast
	toastSeq int
	// heads is where each card's head stands this frame, in the window (notice_place.go).
	heads []ui.Rect
	// arrivalUntil is workspace-arrival.ts · holdingUntil: this device is making a workspace (p7_arrival.go).
	arrivalUntil int64

	doors      []source.MovedDoor
	doorBusy   string
	doorFailed string
	session    *source.TerminalSession
	// restarting: RESTART NOW was pressed and its answer has not come.
	restarting bool

	crash *crashState
	// moreWidest is the ⋯ menu's widest label as last drawn.
	moreWidest float32
	// demo is the demo cast's chip on the status row (isDemoMode).
	demo bool
	// recent is the workspaces newest first (WorkspaceWallHost.tsx · recentRef).
	recent []string

	prefs string // where sounds, light and later are kept; "" keeps them for this run only
}

type shellPrefs struct {
	Sounds string `json:"cookrew.sounds,omitempty"`
	Light  string `json:"cookrew.fold-light,omitempty"`
	Later  string `json:"cookrew.old-login.later,omitempty"`
	// Title is checkpoint-sync.ts · TITLE_MODE_KEY: conclusion (default) or precise.
	Title string `json:"cookrew-checkpoint-title-mode,omitempty"`
	// Rail is the artifact pane by workspace id: hidden, its dragged width, the pinned cards' order
	// (artifact_pane.go). The key is the pinned rail's, whose kept prefs it reads on.
	Rail map[string]panePref `json:"cookrew.agents-rail,omitempty"`
	// ChatTour is "done" once the new Agents page's tour was seen or skipped (agents_chat_tour.go).
	ChatTour string `json:"cookrew.agents-chat-tour,omitempty"`
	// ChatSide is Bench & Shelf's dragged width and its agents' share of its height (agents_chat_side.go).
	ChatSide [2]float32 `json:"cookrew.agents-chat-side,omitempty"`
}

// KeepShellPrefsAt keeps the ⋯ menu's own switches in a file (the renderer's localStorage keys).
func (s *Store) KeepShellPrefsAt(path string) {
	s.shell.prefs = path
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var p shellPrefs
	if json.Unmarshal(raw, &p) == nil {
		s.shell.soundsOff = p.Sounds == "off"
		if _, ok := foldLightNames[p.Light]; ok {
			s.shell.light = p.Light
		}
		s.shell.later = p.Later
		s.shell.titleMode = p.Title
		s.pane.prefs = p.Rail
		s.shell.chatTour = p.ChatTour
		s.chatSideW, s.chatSplit = p.ChatSide[0], p.ChatSide[1]
	}
}

func (s *Store) saveShellPrefs() {
	sh := &s.shell
	if sh.prefs == "" {
		s.keepPanes() // a page, the phone app: no prefs file, its panes go where it keeps things (pane_kept.go)
		return
	}
	p := shellPrefs{Sounds: "on", Light: sh.lightNow(), Later: sh.later, Title: sh.titleMode, Rail: s.pane.prefs,
		ChatTour: sh.chatTour, ChatSide: [2]float32{s.chatSideW, s.chatSplit}}
	if sh.soundsOff {
		p.Sounds = "off"
	}
	raw, _ := json.Marshal(p)
	os.MkdirAll(filepath.Dir(sh.prefs), 0o755)
	os.WriteFile(sh.prefs, raw, 0o644)
}

func (sh *shellState) lightNow() string {
	if sh.light == "" {
		return "hover"
	}
	return sh.light
}

// oldLoginAsk is how often the terminals' login is asked again (TerminalSessionNotice · ASK_MS).
const oldLoginAsk = 5 * time.Minute

// oldLoginRecoveryAsk is how often it is asked while the terminals are stale (herdr-stale-recovery.ts).
const oldLoginRecoveryAsk = 20 * time.Second

// runShell reads each part the source has, and asks the terminals' login again now and then.
// owners is whether the store is its machine's owner's and no room member's, as Run saw it.
func (s *Store) runShell(ctx context.Context, owners bool) {
	src := s.src
	if _, ok := src.(source.Routing); ok {
		// Read at boot, as the renderer's useRouteState: the ⋯ menu offers Routing by it.
		s.update(func() {
			if s.routing == nil || !s.routing.read {
				s.readRoute()
			}
		})
	}
	ask := func(fn func(context.Context)) {
		c, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		fn(c)
	}
	if u, ok := src.(source.UpdateCheck); ok {
		ask(func(c context.Context) {
			if raw, err := u.UpdateStatus(c); err == nil {
				st := parseUpdateStatus(raw)
				s.update(func() { s.shell.update = st; s.learnUpdates(); s.takeUpdate() })
			}
		})
	}
	// The owner's switches and notices (main/owner-routes.ts): a room's member has none to read.
	if t, ok := src.(source.Telemetry); ok && owners {
		ask(func(c context.Context) {
			if st, err := t.TelemetryStatus(c); err == nil {
				s.update(func() { s.shell.telemetry = st })
			}
		})
	}
	if n, ok := src.(source.Notifications); ok && owners {
		ask(func(c context.Context) {
			if on, err := n.NotificationsOn(c); err == nil {
				s.update(func() { s.shell.notify, s.shell.notifyKnown = on, true })
			}
		})
	}
	if d, ok := src.(source.Doors); ok && owners {
		ask(func(c context.Context) {
			if doors, err := d.DoorsMoved(c); err == nil {
				s.update(func() { s.shell.doors = doors })
			}
		})
	}
	if ts, ok := src.(source.TerminalSessions); ok {
		for {
			wait := oldLoginAsk
			ask(func(c context.Context) {
				if st, err := ts.TerminalSession(c); err == nil {
					if st != nil && st.Stale {
						// Being recovered: the card follows it until the terminals are back.
						wait = oldLoginRecoveryAsk
					}
					s.update(func() { s.shell.session = st })
				}
			})
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
		}
	}
}

// shellChange takes the shell's pushes; it answers whether c was one.
func (s *Store) shellChange(c source.Change) bool {
	switch c.Kind {
	case source.EventLogged:
		var e cookrewEvent
		if json.Unmarshal(c.Payload, &e) == nil && e.Type != "" {
			s.addEventToast(e, time.Now().UnixMilli())
			s.metricsHeard()
		}
		// The bar's ARTIFACTS group follows the same log (m17_artifacts.go).
		s.m17Event(c.Payload)
	case source.UpdateStatusChanged:
		s.shell.update = parseUpdateStatus(c.Payload)
		s.takeUpdate()
	case source.DoorMoved:
		var door source.MovedDoor
		if json.Unmarshal(c.Payload, &door) == nil && door.Slug != "" {
			kept := s.shell.doors[:0:0]
			for _, d := range s.shell.doors {
				if d.Slug != door.Slug {
					kept = append(kept, d)
				}
			}
			s.shell.doors = append(kept, door)
		}
	default:
		return false
	}
	return true
}

// noteRecent keeps the wall's recency: the workspace in front goes first.
func (s *Store) noteRecent() {
	id := s.List.ActiveID
	if id == "" || (len(s.shell.recent) > 0 && s.shell.recent[0] == id) {
		return
	}
	next := []string{id}
	for _, r := range s.shell.recent {
		if r != id {
			next = append(next, r)
		}
	}
	s.shell.recent = next
}

// resync is ⋯ → Refresh: the canvas and the list read again, and the account.
func (s *Store) resync() {
	s.moreOpen = false
	src := s.src
	if src == nil {
		return
	}
	s.refreshAccount()
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		state, stateErr := src.Workspace(ctx)
		list, listErr := src.Workspaces(ctx)
		s.update(func() {
			if stateErr == nil && !s.pending {
				s.stateRev++
				s.applyWorkspace(state)
			}
			if listErr == nil && !s.pending {
				s.listRev++
				s.applyList(list)
			}
		})
	}()
}

// act runs one call of the source off the UI thread, with a deadline.
func (s *Store) act(fn func(context.Context)) {
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		fn(ctx)
	}()
}
