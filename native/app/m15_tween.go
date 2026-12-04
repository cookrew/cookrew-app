package app

import (
	"math"
	"sync/atomic"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// THE ZOOM BETWEEN ITS STOPS (zoom-frame.ts · paint, use-zoom-motion.ts ·
// tick). The stops are the renderer's rest pages, cut before this; now they
// are one scene walked between, as the renderer walks it: the value the eye
// has reached (zoom-path.ts · derive) says where the camera is, and each page
// is drawn where that camera would have it, its fade riding the same value.
//
// What a page keeps: the workspaces and this machine's workspaces on the way
// to the crew (one camera scale, sliding), the devices level into the
// workspaces' frame, and the crew, whose faces come out of the open
// workspace's fan on the machine and gather into their rows one after another.
// What it does not draw yet: the wash's own camera, the seam from the crew to
// the artifacts (a cut, the old view's snapshot fading for 220 ms), and the
// thumbnails' grid, which the artifacts page has not drawn (P2).

// m15Zoom is the motion's state: the value reached, the target, the last
// frame's time, the cut's snapshot, and the open card's arrival.
type m15Zoom struct {
	m     *zoom.M15Motion
	aimed bool // the store has been told a stop since the last frame
	now   float64
	last  float64 // when the last frame was drawn, ms
	ghost float64 // from when the old view's snapshot fades, ms

	// freeze holds the value at what a test set it to, for a frame's picture
	// (TestM15Shots); the app never sets it.
	freeze bool

	// The frame just drawn: the camera, and where each face stands in it.
	frame   zoom.M15FrameOut
	ok      bool
	reduced bool

	// faceDrawn is set by the last frame drawn when it had a face that moves
	// on it (a working agent's ensō, a waiting one's blink): the store's own
	// clock redraws while it is set.
	faceDrawn atomic.Bool
	// clockAsked: the face clock's frame request is posted and has not run yet.
	// One at a time (runFaceClock): a UI thread slower than the clock never
	// gathers a queue of empty frames ahead of what the source says.
	clockAsked atomic.Bool
}

// m15Path is the path a stop rests on, and where on it.
func (s *Store) m15Path() (dir zoom.M15Dir, v float64) {
	switch s.stop {
	case StopDevices:
		return zoom.M15Agents, -2
	case StopWorkspaces:
		return zoom.M15Agents, -1
	case StopArtifacts:
		return zoom.M15Items, 0
	}
	return zoom.M15Agents, 1
}

// m15Model is the frame model of what is on the stage now.
func (s *Store) m15Model() zoom.M15Model {
	ws := s.openWorkspace()
	// The devices stop frames its row with the extra tiles in it (use-zoom-motion.ts · layoutOf(…, extras)).
	_, _, extras := s.deviceExtras()
	m := zoom.M15Model{OtherMachines: max(0, len(s.Machines)-1) + extras}
	if local := s.localMachine(); local != nil && local.Snapshot != nil {
		for _, w := range local.Snapshot.Workspaces {
			m.Workspaces = append(m.Workspaces, w.ID)
		}
	}
	if ws == nil {
		if len(m.Workspaces) > 0 {
			m.Active = m.Workspaces[0]
		}
		return m
	}
	for _, a := range ws.Agents {
		m.Agents = append(m.Agents, zoom.Agent{ID: a.ID, Orch: a.Orch})
	}
	m.Ties = s.tiesOf(ws)
	m.Slots = s.crewSlotsOf(ws)
	for _, a := range ws.Agents {
		for _, at := range a.Attachments {
			m.Items = append(m.Items, zoom.Item{ID: at.ID, Owners: []string{a.ID}})
		}
	}
	m.Active = ws.ID
	return m
}

// m15Aim points the zoom at the stop the store is on (goStop, openCrew and
// openArtifacts call it). Across the two paths the old view is a cut: it
// becomes a snapshot that fades.
func (s *Store) m15Aim() {
	t, v := s.m15Path()
	aim := zoom.M15Target{Dir: t, V: v}
	z := &s.m15
	if z.m == nil {
		z.m = zoom.M15NewMotion(aim)
		z.aimed = true
		return
	}
	if z.m.Dir != aim.Dir {
		aim.Jump = z.m.Jump + 1
		z.ghost = nowMs()
	}
	z.m.SetTarget(aim)
	z.aimed = true
}

// m15Move runs the motion's clock for this frame and says whether another
// frame is wanted. The stage is drawn at the store's stop, so the model is
// that stop's: the workspaces' and the devices' stops need no crew, and the
// renderer draws that fan from the same workspace either way.
func (s *Store) m15Move(w, h float64, reduced bool) bool {
	z := &s.m15
	if !z.aimed {
		s.m15Aim()
	}
	if z.m == nil {
		return false
	}
	// Away from the crew no face is hovered: the fold does not wait there to greet the next visit.
	if s.stop != StopAgents && s.hoverFace != "" {
		s.hoverFace = ""
		z.m.Hover = zoom.M15Hover{}
	}
	now := nowMs()
	z.now, z.reduced = now, reduced
	if z.last == 0 {
		z.last = now - 16.667
	}
	if !z.freeze {
		if ghost := z.m.Step(now, z.m.Target(), reduced); ghost {
			z.ghost = now
		}
	}
	var m zoom.M15Model
	if s.stop == StopAgents || s.stop == StopArtifacts {
		m = s.m15Model()
	}
	z.frame = zoom.M15PaintDesk(m, zoom.M15LayoutOf(m), zoom.M15FrameState{
		Dir: z.m.Dir, SV: z.m.V, Focus: s.focus, Leaving: z.m.Leaving, LeavingAmt: z.m.Amount, W: w, H: h,
	})
	z.ok, z.last, z.aimed = true, now, false
	return z.m.Moving(z.m.Target())
}

// m15Moving says the stage is between its stops.
func (s *Store) m15Moving() bool {
	z := &s.m15
	return z.m != nil && z.ok && math.Abs(z.m.V-z.m.Target().V) > 1e-6
}

// m15Cut is how far past a cut the view is: 1 once the 220 ms are over.
func (s *Store) m15Cut() float64 {
	if s.m15.ghost == 0 {
		return 1
	}
	return math.Max(0, math.Min(1, (s.m15.now-s.m15.ghost)/zoom.M15GhostMS))
}

// m15Page draws a stop's page this frame: how much of it shows, and — where a
// cut left the view it came from — arriving out of the paper. The camera is
// the page's own (m15Cam); a transform on the page would leave every press
// where the page used to be, so the move is in the camera, not in the layout.
//
// The fade's box moves every id on the page as it comes and goes (an element's
// id is its place among its siblings, and a press is read by the next pass at
// the id it hit), so it is held as it was while a press is down (press_hold.go):
// a press across the frame the walk ended in clicked nothing
// (TestPressTileAsThePageArrives). It cannot always be there: the page's cards
// stand over the dock, and ZIndex orders a box's children among themselves.
func (s *Store) m15Page(c *ui.Context, stop Stop, w, h float64, build func()) {
	z := &s.m15
	op := float32(1)
	if z.ok && !z.reduced && s.m15Moving() {
		op = min(1, s.m15PageOpacity(stop)*float32(s.m15Cut()))
	}
	if !s.held("m15-page", op < 1) {
		build()
		return
	}
	ui.Box(c.Key("m15-page")).Absolute().Size(float32(w), float32(h)).Opacity(op).Children(build)
}

// m15Cam is the camera a stop's page is drawn at this frame: its own at rest,
// the frame's (zoom-frame.ts · paint) on the way between stops.
func (s *Store) m15Cam(stop Stop, rest cam) cam {
	z := &s.m15
	if !z.ok || z.reduced || !s.m15Moving() {
		return rest
	}
	switch stop {
	case StopWorkspaces:
		// The machine's own screen: its layer has a camera of its own (paint ·
		// the device layer), the workspaces drawn on it at SWS to the scene's unit.
		return cam{z.frame.Device.S, z.frame.Device.Ox, z.frame.Device.Oy}
	case StopAgents, StopArtifacts:
		return cam{z.frame.Scene.S, z.frame.Scene.Ox, z.frame.Scene.Oy}
	}
	return rest
}

// m15PageOpacity is how much of a page the frame shows.
func (s *Store) m15PageOpacity(stop Stop) float32 {
	z := &s.m15
	if !z.ok || z.reduced {
		return 1
	}
	if stop == StopDevices {
		// The devices level is all there at its own stop, and goes as the dive
		// into a machine takes over (paint · the devices layer's fade).
		return float32(z.frame.Devices.O)
	}
	if stop == StopWorkspaces {
		return float32(z.frame.Device.O)
	}
	// The crew and the artifacts go as the thumbnails take the camera (paint · gone).
	d := zoom.M15Derive(z.m.Dir, z.m.V)
	return float32(1 - zoom.M15Ease(d.P))
}

// m15RestCamAt is the camera the frame of a stop has at rest, as paint works
// it out: the crew's box on the group's (zoom-frame.ts · boxAt), where the
// stop page fits the whole crew.
func (s *Store) m15RestCamAt(stop Stop, w, h float64) cam {
	if stop == StopAgents || stop == StopArtifacts {
		m := s.m15Model()
		L := zoom.M15LayoutOf(m)
		_, v := s.m15Path()
		if s.m15.m != nil {
			v = s.m15.m.Target().V
		}
		focus := s.focus
		if stop == StopArtifacts {
			focus = ""
		}
		k := zoom.M15DeskCamera(L, max(0, v), focus, w, h)
		return cam{k.S, k.Ox, k.Oy}
	}
	ids := s.m15LocalIDs()
	switch stop {
	case StopDevices:
		d := zoom.DeviceOf(ids, false, zoom.DefaultScreenAspect, zoom.ScreenCols(len(ids), zoom.DefaultScreenAspect), 0, 0)
		fw, fh := zoom.MachineFrameOf(d.Screen, false)
		_, _, extras := s.deviceExtras()
		place := zoom.MachinesAt(max(0, len(s.Machines)-1)+extras, fw, fh, false)
		S := zoom.FitScale(place.Box, w, h)
		return cam{S, w/2 - S*place.CX, h/2 - S*place.Box.CY}
	}
	return deviceCam(s.m15Device(w, h), w, h)
}

// m15LocalIDs are this machine's workspaces, as the devices level lists them.
func (s *Store) m15LocalIDs() []string {
	local := s.localMachine()
	if local == nil || local.Snapshot == nil {
		return nil
	}
	ids := make([]string, len(local.Snapshot.Workspaces))
	for i, ws := range local.Snapshot.Workspaces {
		ids[i] = ws.ID
	}
	return ids
}

// m15Device is the workspaces stop's device, as stopWorkspaces lays it.
func (s *Store) m15Device(w, h float64) zoom.Device {
	ids := s.m15LocalIDs()
	cols := zoom.ScreenGridCols(w, h, false, zoom.DefaultTileSize)
	d := zoom.DeviceOf(ids, false, zoom.DefaultScreenAspect, 0, zoom.DefaultTileSize, cols)
	if !d.Fill {
		d = zoom.DeviceOf(ids, false, zoom.DefaultScreenAspect, 0, zoom.DefaultTileSize, 0)
	}
	return d
}

// m15FaceOverride is a face where the frame puts it instead of its row place:
// on the way out of the open workspace's fan, or back into it.
type m15FaceOverride struct {
	X, Y, S float64 // in the rest page's own units, at its camera
}

// m15FaceOf is where the frame puts an agent's face, read in the crew page's
// camera: nil at the crew, where it stands in its row.
func (s *Store) m15FaceOf(id string, K cam) *m15FaceOverride {
	z := &s.m15
	if !z.ok || z.reduced || z.m == nil || z.m.Dir != zoom.M15Agents || z.m.V >= 1 {
		return nil
	}
	f, ok := z.frame.Faces[id]
	if !ok {
		return nil
	}
	S, Ox, Oy := z.frame.Scene.S, z.frame.Scene.Ox, z.frame.Scene.Oy
	return &m15FaceOverride{
		X: (Ox + f.X*S - K.Ox) / K.S,
		Y: (Oy + f.Y*S - K.Oy) / K.S,
		S: f.S * S / K.S,
	}
}

// m15Under draws the page beneath the one on show, while the zoom is on its
// way: the machine and its workspaces stay under the crew and the artifacts as
// the renderer's scene keeps them, and the machines stay under the workspaces
// as the dive into one begins. It is a picture only: nothing on it takes a press.
//
// Its box is there at rest too, empty, keyed as m15Page's is (see there).
func (s *Store) m15Under(c *ui.Context, k Ink, w, h float64) {
	z := &s.m15
	var op float64
	var under func()
	if z.ok && !z.reduced && s.m15Moving() {
		switch s.stop {
		case StopAgents, StopArtifacts:
			// The machine, under the crew that comes out of its fan.
			op, under = z.frame.Device.O, func() { s.stopWorkspaces(c, k, w, h) }
		case StopWorkspaces:
			// Every machine, under the dive into this one's screen.
			op, under = z.frame.Devices.O, func() { s.stopDevices(c, k, w, h) }
		}
	}
	box := ui.Box(c.Key("m15-under")).Absolute().Size(float32(w), float32(h)).PassThrough()
	if under != nil && op > 0.01 {
		box.Opacity(float32(op)).Children(under)
	}
}

// m15ThumbsCam is the artifacts page's camera: its own at rest (with how far
// its grid can scroll), the frame's on the way between stops.
func (s *Store) m15ThumbsCam(rest cam, panMax float64) (cam, float64) {
	return s.m15Cam(StopArtifacts, rest), panMax
}
