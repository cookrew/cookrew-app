package app

import (
	"context"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE ROLES RAIL (owner 2026-12-06, "Roles + TODO" design): the Agents view's
// left rail lists the saved roles (src/shared/role.ts: a distilled prompt plus
// skills and a kind). A role is dragged:
//
//   - onto an agent: that session takes it on (role:give). 4 s to undo first;
//     a busy agent gets it when its turn ends; its face then wears a DASHED
//     badge (this session only).
//   - onto empty canvas: a new agent is recruited with it (terminal:create
//     roleName), which wears a SOLID badge (started with that role).
//
// A click opens the role's detail (prompt AND skills, role_sheet.go), whose
// GIVE TO… lets the next tapped face take it. The rail stands on a desk only,
// beside the crew; the right rail (todo_rail.go) is untouched.

// roleUndoFor is how long a drop waits for UNDO (a var only so a test need not wait it out).
var roleUndoFor = 4 * time.Second

const (
	roleRailW     = 208.0
	roleListFresh = 30 * time.Second
	roleNoteFor   = 6 * time.Second
	roleDragStart = 5.0
	roleDropReach = 14.0 // px past a face's edge that still counts as on it
	// A distill is one model call over the agent's record: long, and a person is watching.
	roleDistillFor = 200 * time.Second
)

// roleFace is one face of the Agents stop as the last frame drew it, in window px.
type roleFace struct {
	id, name   string
	x, y, size float32
}

type roleDrag struct {
	role    source.SavedRole
	x0, y0  float32 // the press, in window px
	dx, dy  float32
	moved   bool
	seen    bool
	pointer ui.PointerType
}

// roleUndo is a drop waiting out its 4 s: to an agent, or a recruit when agentID is "".
type roleUndo struct {
	role      source.SavedRole
	agentID   string
	agentName string
	at        time.Time
}

// roleDesk is the rail's state between frames.
type roleDesk struct {
	list    []source.SavedRole
	asked   time.Time
	loading bool
	err     string
	drag    *roleDrag
	press   map[string][2]float32 // a chip's last press, in window px
	pressAt [2]float32            // the rail's last press, in window px (the rail sees it before its chip)
	pointer ui.PointerType
	// dropped: a drag's release must not also open the chip it started on.
	dropped string
	undo    *roleUndo
	note    string
	noteAt  time.Time
	// picking: GIVE TO… — the next face tapped takes this role.
	picking *source.SavedRole
	faces   []roleFace
	crew    [4]float32 // the crew's area in window px: left, top, right, bottom
	detail  *roleDetailSheet
	review  *roleReview
}

// roleBook is the source's saved roles, when it has them.
func (s *Store) roleBook() (source.RoleBook, bool) {
	// The roles are the sandbox owner's library, not a room's: a member's app has none (p6_room_app.go).
	if s.member != nil {
		return nil, false
	}
	b, ok := s.src.(source.RoleBook)
	return b, ok
}

// roleRailW is the rail's width on a stage w wide (after the right rail): 0 is no rail.
func (s *Store) roleRailW(w float64) float64 {
	if _, ok := s.roleBook(); !ok || p6Narrow(w-roleRailW) {
		return 0
	}
	return roleRailW
}

// roleCall runs do off the UI thread with its own deadline and hands its answer back on it.
func roleCall[T any](s *Store, timeout time.Duration, do func(context.Context) (T, error), done func(T, error)) {
	if s.ctx == nil || s.update == nil {
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, timeout)
	go func() {
		v, err := do(ctx)
		cancel()
		s.update(func() {
			if s.ctx.Err() == nil {
				done(v, err)
			}
		})
	}()
}

// roleLoad asks for the list when it is stale (or was dropped by a save).
func (s *Store) roleLoad() {
	r := &s.roles
	book, ok := s.roleBook()
	if !ok || r.loading || (!r.asked.IsZero() && time.Since(r.asked) < roleListFresh) {
		return
	}
	r.loading, r.asked = true, time.Now()
	roleCall(s, 15*time.Second, func(ctx context.Context) ([]source.SavedRole, error) { return book.Roles(ctx) }, func(list []source.SavedRole, err error) {
		r.loading = false
		if err != nil {
			r.err = err.Error()
			return
		}
		r.err, r.list = "", list
	})
}

// roleRefresh drops the list so the next frame asks again.
func (s *Store) roleRefresh() { s.roles.asked = time.Time{} }

// roleNote shows a word for a few seconds; its own timer takes it down when nothing else redraws.
func (s *Store) roleNote(text string) {
	at := time.Now()
	s.roles.note, s.roles.noteAt = text, at
	if s.update == nil {
		return
	}
	time.AfterFunc(roleNoteFor, func() {
		s.update(func() {
			if s.roles.noteAt == at {
				s.roles.note = ""
			}
		})
	})
}

func skillCount(n int) string {
	if n == 1 {
		return "1 SKILL"
	}
	return strconv.Itoa(n) + " SKILLS"
}

// roleFacesFrame starts the Agents stop's frame: its faces are drawn again.
func (s *Store) roleFacesFrame() { s.roles.faces = s.roles.faces[:0] }

// roleFaceAt records where a face stands (its centre in the stage's px), for a drop's aim.
// From the camera, never by asking the face: an element asked for its place while it
// is built stops taking presses in that frame.
func (s *Store) roleFaceAt(id, name string, cx, cy float64, size float32) {
	top := float32(s.headH())
	s.roles.faces = append(s.roles.faces, roleFace{id, name, float32(cx) - size/2, float32(cy) + top - size/2, size})
}

// roleAim is what a drag dropped at (x, y) in window px would do: an agent's id, "" for a recruit, ok false for nothing.
func (s *Store) roleAim(x, y float32) (id, name string, ok bool) {
	best := float32(math.MaxFloat32)
	for _, f := range s.roles.faces {
		cx, cy := f.x+f.size/2, f.y+f.size/2
		d := float32(math.Hypot(float64(x-cx), float64(y-cy)))
		if d <= f.size/2+roleDropReach && d < best {
			best, id, name, ok = d, f.id, f.name, true
		}
	}
	if ok {
		return id, name, true
	}
	a := s.roles.crew
	if x >= a[0] && x <= a[2] && y >= a[1] && y <= a[3] {
		return "", "", true
	}
	return "", "", false
}

// roleDropOn is the face a drag would give its role to, for its ring.
func (s *Store) roleDropOn() string {
	d := s.roles.drag
	if d == nil || !d.moved {
		return ""
	}
	id, _, ok := s.roleAim(d.x0+d.dx, d.y0+d.dy)
	if !ok {
		return ""
	}
	return id
}

// roleRail draws the rail at the left of the stage, w wide.
func (s *Store) roleRail(c *ui.Context, k Ink, w, h float64) {
	s.roleLoad()
	r := &s.roles
	if d := r.drag; d != nil {
		d.seen = false
	}
	W := float32(w)
	top := float32(s.headH())
	rail := ui.Box(c.Key("role-rail")).Absolute().Left(0).Top(0).Size(W, float32(h)).Background(k.Card).
		BorderWidth(0, 1, 0, 0).BorderColor(k.Hair2).ZIndex(5).Clip().Label("Roles")
	// The rail stands at the stage's top left, so a press it sees is where the pointer is in the window.
	rail.ObserveInput(func(ev ui.InputEvent) {
		if ev.Kind == ui.InputPointerDown {
			r.pressAt = [2]float32{ev.X, ev.Y + top}
		}
	})
	rail.Children(func() {
		ui.Column(c).Fill().Children(func() {
			ui.Row(c).FillWidth().Height(40).Padding(0, 12).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, k.caps("ROLES")).Font(k.mono()).FontSize(9.5).LetterSpacing(k.track(0.76)).TextColor(k.Ink).Grow(1)
				if len(r.list) > 0 {
					ui.Text(c, strconv.Itoa(len(r.list))).Font(k.mono()).FontSize(9.5).TextColor(k.InkSoft)
				}
			})
			ui.Box(c).FillWidth().Height(1).Background(k.Hair2)
			ui.Scroll(c).FillWidth().Grow(1).Children(func() {
				ui.Column(c).FillWidth().Padding(8).Gap(8).Children(func() {
					switch {
					case r.err != "" && len(r.list) == 0:
						roleHint(c, k, r.err)
					case r.list == nil:
						roleHint(c, k, "Reading roles…")
					case len(r.list) == 0:
						roleHint(c, k, "No roles yet. Right-click an agent → MAKE ROLE to distill one from its work.")
					}
					for _, role := range r.list {
						s.roleChip(c, k, role, W-16)
					}
					if len(r.list) > 0 {
						roleHint(c, k, "Drag a role onto an agent: it takes it on for this session. Onto empty canvas: a new agent starts with it.")
					}
				})
			})
		})
	})
	s.roleDragDone()
}

func roleHint(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(k.mono()).FontSize(9.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Padding(4, 4)
}

// roleChip is one role: its name, summary and how many skills; pressed and moved, it drags.
// (A role's kind and lane are gone, 2026-12-07: they named a behaviour nothing enforced.)
func (s *Store) roleChip(c *ui.Context, k Ink, role source.SavedRole, w float32) {
	r := &s.roles
	sub := skillCount(len(role.Skills))
	if role.Legacy {
		sub = "PROMPT ONLY"
	}
	chip := ui.Column(c.Key("role-chip-"+role.ID)).Width(w).Padding(8, 10).Gap(3).Radius(k.R(6)).Background(k.Paper).
		Border(1, k.Hair2).Label("Role " + role.Name + ", " + strings.ToLower(sub))
	if d := r.drag; d != nil && d.moved && d.role.ID == role.ID {
		chip.Opacity(0.45)
	} else if chip.Hovered() {
		chip.Border(1, k.Rule)
	}
	chip.Children(func() {
		ui.Text(c, role.Name).Font(k.face()).FontSize(14).FontWeight(500).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0)
		ui.Text(c, sub).Font(k.mono()).FontSize(8).LetterSpacing(k.track(0.4)).TextColor(k.InkSoft).SingleLine()
		if role.Summary != "" {
			ui.Text(c, role.Summary).Font(Sans).FontSize(11).LineHeight(1.35).TextColor(k.Ink).MaxLines(2).Wrap()
		}
	})
	s.roleChipHands(chip, role)
}

// roleChipHands is a chip's press and drag: a press opens the role, a press
// moved drags it onto a face (the rail's chip and the strip's alike).
func (s *Store) roleChipHands(chip ui.Element, role source.SavedRole) {
	r := &s.roles
	id := role.ID
	// Which chip a press is on; where it is in the window, the rail saw first (roleRail).
	chip.ObserveInput(func(ev ui.InputEvent) {
		if ev.Kind == ui.InputPointerDown {
			r.pointer = ev.Pointer
			if r.press == nil {
				r.press = map[string][2]float32{}
			}
			r.press[id] = r.pressAt
		}
	})
	chip.OnClick(func() {
		if r.dropped == id {
			r.dropped = ""
			return
		}
		s.openRoleDetail(role)
	})
	dx, dy, held := chip.Dragged()
	if !held || r.pointer == ui.PointerTouch {
		return
	}
	d := r.drag
	if d == nil || d.role.ID != id {
		p := r.press[id]
		d = &roleDrag{role: role, x0: p[0], y0: p[1], pointer: r.pointer}
		r.drag = d
	}
	d.seen = true
	d.dx += dx
	d.dy += dy
	if !d.moved && math.Hypot(float64(d.dx), float64(d.dy)) > roleDragStart {
		d.moved = true
	}
}

// roleDragDone ends the rail's frame: a drag no longer held drops where it is.
func (s *Store) roleDragDone() {
	r := &s.roles
	d := r.drag
	if d == nil || d.seen {
		return
	}
	r.drag = nil
	if !d.moved {
		return
	}
	r.dropped = d.role.ID
	id, name, ok := s.roleAim(d.x0+d.dx, d.y0+d.dy)
	if ok {
		s.roleDropped(d.role, id, name)
	}
}

// roleDropped holds the drop for its 4 s of undo, then does it.
func (s *Store) roleDropped(role source.SavedRole, agentID, agentName string) {
	u := &roleUndo{role: role, agentID: agentID, agentName: agentName, at: time.Now()}
	s.roles.undo = u
	s.roles.picking = nil
	if s.update == nil {
		return
	}
	time.AfterFunc(roleUndoFor, func() {
		s.update(func() {
			if s.roles.undo == u {
				s.roles.undo = nil
				s.roleCommit(u)
			}
		})
	})
}

// roleCommit gives the role, or recruits with it, once the undo has run out.
func (s *Store) roleCommit(u *roleUndo) {
	if u.agentID == "" {
		makers, ok := s.src.(source.Makers)
		if !ok {
			s.roleNote("This view cannot start agents.")
			return
		}
		roleCall(s, 30*time.Second, func(ctx context.Context) (struct{}, error) {
			_, err := makers.CreateTerminal(ctx, map[string]any{"name": u.role.Name, "preset": "", "roleName": u.role.Name, "orch": false})
			return struct{}{}, err
		}, func(_ struct{}, err error) {
			if err != nil {
				s.roleNote("Could not start a " + u.role.Name + ": " + err.Error())
				return
			}
			s.roleNote("A new agent started as “" + u.role.Name + "”.")
		})
		return
	}
	book, ok := s.roleBook()
	if !ok {
		return
	}
	roleCall(s, 30*time.Second, func(ctx context.Context) (source.SessionRole, error) { return book.RoleGive(ctx, u.role.ID, u.agentID) }, func(got source.SessionRole, err error) {
		switch {
		case err != nil:
			s.roleNote(u.agentName + " did not take “" + u.role.Name + "”: " + err.Error())
		case got.Pending:
			s.roleNote("“" + u.role.Name + "” goes to " + u.agentName + " when its turn ends.")
		default:
			s.roleNote(u.agentName + " has “" + u.role.Name + "” for this session.")
		}
	})
}

// roleFaceClick is a face's click while GIVE TO… is on: that face takes the role. False: not picking.
func (s *Store) roleFaceClick(id, name string) bool {
	p := s.roles.picking
	if p == nil {
		return false
	}
	s.roleDropped(*p, id, name)
	return true
}

// roleBadge is the role an agent holds, under its name: solid when it started with it, dashed for this session only.
func (s *Store) roleBadge(c *ui.Context, k Ink, id string, cx, top float64, K cam, back float32) {
	n := s.cardNode(id)
	name, dashed, pending := "", false, false
	switch {
	case n == nil:
	case n.SessionRole != nil:
		name, dashed, pending = n.SessionRole.Name, true, n.SessionRole.Pending
	case n.Role != nil && *n.Role != "":
		name = *n.Role
	}
	if name == "" {
		steadyGap(c)
		return
	}
	label := "Role " + name
	word := Caps(name)
	if dashed {
		label += ", this session only"
	}
	if pending {
		label += ", waiting for its turn to end"
		word += " …"
	}
	size := max(8, K.L(9.5))
	row := ui.Row(c).Width(K.L(200)).Justify(ui.Center).Opacity(back)
	At(row.Children(func() {
		b := ui.Row(c.Key("role-badge-"+id)).Padding(1, 6).Radius(k.R(999)).Background(k.Paper).Border(1, k.SealText).Label(label)
		if dashed {
			b.BorderStyle(ui.BorderDashed)
		}
		if pending {
			b.Opacity(0.6)
		}
		b.Children(func() {
			ui.Text(c, word).Font(k.mono()).FontSize(size).LetterSpacing(k.track(0.5)).TextColor(k.SealText).SingleLine().MaxWidth(K.L(180))
		})
	}), cx-100*K.S, top)
}

// roleOverlay draws, over everything: the role under a drag, the undo, the last word, and the sheets.
func (s *Store) roleOverlay(c *ui.Context, k Ink, ww, wh float32) {
	r := &s.roles
	if d := r.drag; d != nil && d.moved {
		x, y := d.x0+d.dx, d.y0+d.dy
		_, aimName, ok := s.roleAim(x, y)
		hint := "drop on an agent, or on empty canvas"
		switch {
		case ok && aimName != "":
			hint = "give to " + aimName
		case ok:
			hint = "start a new agent with it"
		}
		At(ui.Column(c.Key("role-ghost")).Padding(6, 10).Gap(2).Radius(k.R(6)).Background(k.Card).Border(1, k.Rule).
			Shadow(0, 8, 20, 0, k.shadow(k.Shadow)).ZIndex(140).PassThrough().Children(func() {
			ui.Text(c, d.role.Name).Font(k.face()).FontSize(13).TextColor(k.Ink).NoWrap()
			ui.Text(c, k.caps(hint)).Font(k.mono()).FontSize(8).LetterSpacing(k.track(0.4)).TextColor(k.SealText).NoWrap()
		}), float64(x)+12, float64(y)+10)
	}
	bar := func(key, text, action string, do func()) {
		w := min(ww-32, 520)
		barBG, barInk, barEdge := k.Ink, k.Paper, k.Paper
		if k.machineBar() {
			barBG, barInk, barEdge = k.Card, k.Ink, k.Rule // a paper bar with its words, never a black slab
		}
		ui.Row(c.Key(key)).Absolute().Left((ww-w)/2).Bottom(92).Width(w).Padding(10, 14).Gap(10).AlignItems(ui.Center).
			Background(barBG).Border(1, barEdge).Radius(k.R(8)).Shadow(0, 8, 24, 0, k.shadow(k.Shadow)).ZIndex(135).Label(text).Children(func() {
			ui.Text(c, text).Font(Sans).FontSize(12.5).TextColor(barInk).Wrap().Grow(1).Shrink(1).MinWidth(0)
			if action != "" {
				ui.Box(c).Padding(4, 8).Radius(k.R(4)).Border(1, barEdge).Key(key + "-act").Label(action).OnClick(do).Children(func() {
					ui.Text(c, action).Font(k.mono()).FontSize(9.5).LetterSpacing(k.track(0.76)).TextColor(barInk).NoWrap()
				})
			}
		})
	}
	switch {
	case r.undo != nil:
		u := r.undo
		text := "Giving “" + u.role.Name + "” to " + u.agentName + " for this session…"
		if u.agentID == "" {
			text = "Starting a new agent as “" + u.role.Name + "”…"
		}
		bar("role-undo", text, "UNDO", func() { r.undo = nil })
	case r.picking != nil:
		bar("role-pick", "Tap an agent to give it “"+r.picking.Name+"” for this session.", "CANCEL", func() { r.picking = nil })
		if c.Shortcut(0, ui.KeyEscape) {
			r.picking = nil
		}
	case r.note != "":
		bar("role-note", r.note, "OK", func() { r.note = "" })
	default:
		steadyGap(c)
	}
	if r.detail != nil {
		s.roleDetailView(c, k, ww, wh)
	} else {
		steadyGap(c)
	}
	if r.review != nil {
		s.roleReviewView(c, k, ww, wh)
	} else {
		steadyGap(c)
	}
}
