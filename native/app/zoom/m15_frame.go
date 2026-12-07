package zoom

import "math"

// ONE FRAME OF THE ZOOM, ON A DESK (zoom-frame.ts · paint, zoom-camera.ts).
// Everything drawn follows from the path value: the scene's camera (the crew,
// the card, the pivot to the thumbnails), the device layer's (this machine's
// workspaces' tiles), the devices layer's (every machine), what each shows,
// and where each agent's face stands on the way from the tile's fan to the
// crew and on to the shelf. Desk only: a phone's cameras (phoneCamera,
// phoneThumbs) and its words drawn at one size (scene-words.ts) are not here.

// M15GroupBox is zoom-camera.ts · GROUP_BOX.
var M15GroupBox = Box{W: 430, H: 320, CY: 0}

const (
	m15FanShown = 6
	m15FanReach = 116
	m15FanStep  = 23
	m15FanLean  = 16
	m15FanFace  = 1.05

	m15DeskBar         = 72
	m15DeskMargin      = 16
	m15DeskCardS       = 1.4
	m15DeskThumbRows   = 4
	m15TileGone0       = -0.3
	m15TileGone1       = -0.05
	m15AgentsOnly0     = -1.85
	m15AgentsOnly1     = -1.45
	m15WashW, m15WashH = 1200, 540
)

// m15CardSeen is zoom-camera.ts · CARD_SEEN (the card and its remove mark).
var m15CardSeen = struct{ X, Y, W, H float64 }{-34, -46, 244 + 34, -34 + 244 + 46}

// M15Fan is a face on the tile's fan: where, how large, how leant.
type M15Fan struct{ X, Y, S, R float64 }

// M15FanOf is zoom-layout.ts · fanOf.
func M15FanOf(n int) []M15Fan {
	m := min(n, m15FanShown)
	mid := float64(m-1) / 2
	step := 0.0
	if m > 1 {
		step = math.Min(m15FanStep, m15FanReach/float64(m-1))
	}
	lean := 0.0
	if mid > 0 {
		lean = math.Min(6, m15FanLean/mid)
	}
	out := make([]M15Fan, m)
	for i := range out {
		k := float64(i) - mid
		out[i] = M15Fan{X: k * step, Y: -10 - (mid-math.Abs(k))*2.5, S: m15FanFace, R: k * lean}
	}
	return out
}

// M15StackOf is zoom-layout.ts · stackOf: the first agent on top, those the fan does not show under its first face.
func M15StackOf(agents []Agent) map[string]M15Fan {
	n := len(agents)
	fan := M15FanOf(n)
	under := n - len(fan)
	out := map[string]M15Fan{}
	for i := 0; i < n; i++ {
		a := agents[n-1-i]
		if len(fan) > 0 {
			out[a.ID] = fan[max(0, i-under)]
		}
	}
	return out
}

// M15Cam is a camera: screen = O + p·S.
type M15Cam struct{ S, Ox, Oy float64 }

// M15Layout is zoom-frame.ts · layoutOf for a desk.
type M15Layout struct {
	Stack      map[string]M15Fan
	Crew       Crew
	CardBox    Box
	Thumbs     Thumbs
	Device     Device
	DevicesBox Box
	DevicesCX  float64
}

// M15Model is the part of zoom-frame.ts · FrameModel a desk frame reads.
type M15Model struct {
	Agents        []Agent
	Items         []Item
	Ties          []Tie
	Workspaces    []string
	OtherMachines int
	ScreenAspect  float64 // 0: 16:10
	Active        string
	CrewCols      int // 0: the default
	// Slots is the crew as the hand arranged it (slots.go): the frame lays the faces where the stop does.
	Slots      map[string]string
	DeviceCols int
	TileSize   float64 // 0: an agent card's own
	FitCols    int
}

// M15LayoutOf is zoom-frame.ts · layoutOf(model, false).
func M15LayoutOf(m M15Model) M15Layout {
	aspect := m.ScreenAspect
	if aspect == 0 {
		aspect = DefaultScreenAspect
	}
	crew := CrewOf(m.Agents, false, m.CrewCols, m.Ties)
	crew.At = WithSlots(AgentIDs(m.Agents), crew.At, m.Slots)
	device := DeviceOf(m.Workspaces, false, aspect, m.DeviceCols, m.TileSize, m.FitCols)
	fw, fh := MachineFrameOf(device.Screen, false)
	machines := MachinesAt(m.OtherMachines, fw, fh, false)
	return M15Layout{
		Stack:      M15StackOf(m.Agents),
		Crew:       crew,
		CardBox:    Box{W: crew.Box.W + 240, H: crew.Box.H + 252, CY: crew.Box.CY + 60},
		Thumbs:     ThumbsOf(m.Items, m.Agents, false),
		Device:     device,
		DevicesBox: machines.Box,
		DevicesCX:  machines.CX,
	}
}

// M15BoxAt is zoom-camera.ts · boxAt.
func M15BoxAt(L M15Layout, z float64) Box {
	mix := func(a, b Box, t float64) Box {
		return Box{W: M15Lerp(a.W, b.W, t), H: M15Lerp(a.H, b.H, t), CY: M15Lerp(a.CY, b.CY, t)}
	}
	if z <= 1 {
		return mix(M15GroupBox, L.Crew.Box, M15Ease(z))
	}
	return mix(L.Crew.Box, L.CardBox, M15Ease(M15Clamp01(z-1)))
}

func m15LerpCam(a, b M15Cam, t float64) M15Cam {
	return M15Cam{S: math.Exp(M15Lerp(math.Log(a.S), math.Log(b.S), t)), Ox: M15Lerp(a.Ox, b.Ox, t), Oy: M15Lerp(a.Oy, b.Oy, t)}
}

// M15DeskCamera is zoom-camera.ts · deskCamera.
func M15DeskCamera(L M15Layout, z float64, focus string, w, h float64) M15Cam {
	fitAt := func(b Box) M15Cam {
		S := FitScale(b, w, h)
		return M15Cam{S, w / 2, h/2 - b.CY*S}
	}
	if z <= 1 {
		return fitAt(M15BoxAt(L, z))
	}
	at := L.Crew.At[focus]
	cx := at.X + m15CardSeen.X + m15CardSeen.W/2
	cy := at.Y + m15CardSeen.Y + m15CardSeen.H/2
	vh := h - m15DeskBar
	S := math.Min(m15DeskCardS, math.Min((w-m15DeskMargin*2)/m15CardSeen.W, (vh-m15DeskMargin*2)/m15CardSeen.H))
	card := M15Cam{S, w/2 - cx*S, vh/2 - cy*S}
	return m15LerpCam(fitAt(L.Crew.Box), card, M15Ease(M15Clamp01(z-1)))
}

// M15DeviceCam is zoom-camera.ts · deviceCam on a desk, unscrolled (Ox is the view's centre).
func M15DeviceCam(d Device, w, h float64) M15Cam {
	S := math.Min(d.Face, (w-32)/d.Box.W)
	panMax := math.Max(0, m15DeskMargin+d.Box.H*S-(h-m15DeskBar))
	if panMax == 0 {
		return M15Cam{S, w / 2, (h-m15DeskBar)/2 - d.Box.CY*S}
	}
	return M15Cam{S, w / 2, m15DeskMargin - (d.Box.CY-d.Box.H/2)*S}
}

// M15DeskThumbs is zoom-camera.ts · deskThumbs, unscrolled; panMax > 0 when the grid scrolls.
func M15DeskThumbs(T Thumbs, w, h float64) (M15Cam, float64) {
	box := T.Box
	viewH := 520 + (m15DeskThumbRows-1)*T.RowH
	S := FitScale(Box{W: box.W, H: math.Min(box.H, viewH), CY: box.CY}, w, h)
	panMax := 0.0
	if box.H > viewH {
		panMax = math.Max(0, m15DeskMargin+box.H*S-(h-m15DeskBar))
	}
	if panMax == 0 {
		return M15Cam{S, w / 2, h/2 - box.CY*S}, 0
	}
	return M15Cam{S, w / 2, m15DeskMargin - (box.CY-box.H/2)*S}, panMax
}

// M15Layer is a layer's transform (translate(Ox, Oy) scale(S)) and how much of it shows.
type M15Layer struct {
	M15Cam
	O float64
}

// M15Face is an agent at this frame: its node (X, Y, O), its face (R, S, AvO) and its card (CardK, CardO).
type M15Face struct {
	X, Y, O, R, S, AvO    float64
	CardKX, CardKY, CardO float64
	// Lift is how high the fold round a hovered agent raises the face (its shadow, zoom.css · --zv-lift).
	Lift float64
	// rawLift is Lift before it is stepped to 0.05: the oracle test reads it
	// to tell a last-bit float difference at a rounding half from a real one.
	rawLift float64
}

// M15FrameOut is what paint writes, for a desk with nothing dragged.
type M15FrameOut struct {
	Scene      M15Cam
	Device     M15Layer
	Devices    M15Layer
	AgentsOnly float64
	Wash       struct{ Y, SX, SY, O float64 }
	Faces      map[string]M15Face
	// The crew's light at rest (⋯ → Agent light) and the fold's faces round a
	// hovered agent, in the crew's units, and how much of each shows.
	Glow  []FoldFace
	GlowO float64
	Fold  []FoldFace
	FoldO float64
}

// M15FrameState is zoom-frame.ts · FrameState, the part a desk frame reads.
type M15FrameState struct {
	Dir        M15Dir
	SV         float64
	Focus      string
	Leaving    string
	LeavingAmt float64
	W, H       float64
	// The agent the pointer rests on and how far its fold has come (0–1); how the crew is lit at rest.
	Hover    string
	HoverAmt float64
	Light    string
}

// M15PaintDesk is zoom-frame.ts · paint's cameras, opacities and faces on a desk.
func M15PaintDesk(m M15Model, L M15Layout, st M15FrameState) M15FrameOut {
	d := M15Derive(st.Dir, st.SV)
	zIn, P, I := d.Z, d.P, d.I
	z := math.Max(0, zIn)
	pc := M15Ease(P)
	iz := M15Ease(I)
	w, h := st.W, st.H
	var out M15FrameOut

	bA := M15BoxAt(L, z)
	c := M15DeskCamera(L, z, st.Focus, w, h)
	aS, aOx, aOy := c.S, c.Ox, c.Oy
	slot := L.Device.At[m.Active]
	dc := M15DeviceCam(L.Device, w, h)
	fw, fh := MachineFrameOf(L.Device.Screen, false)
	screenK := ScreenFit(L.Device.Screen, fw, fh)
	camD := dc.S
	camDD := FitScale(L.DevicesBox, w, h)
	var dS, dOx, dOy float64
	if zIn < -1 {
		k := M15Ease(zIn + 2)
		s0 := camDD * screenK
		dS = math.Exp(M15Lerp(math.Log(s0), math.Log(camD), k))
		dOx = M15Lerp(w/2-camDD*L.DevicesCX, w/2, k)
		dOy = M15Lerp(h/2-camDD*L.DevicesBox.CY-s0*L.Device.Box.CY, dc.Oy, k)
		aS = dS * SWS
		aOx = dOx + dS*slot.X
		aOy = dOy + dS*slot.Y
	} else {
		if zIn < 0 {
			k := M15Ease(zIn + 1)
			aS = math.Exp(M15Lerp(math.Log(camD*SWS), math.Log(aS), k))
			aOx = M15Lerp(w/2+camD*slot.X, aOx, k)
			aOy = M15Lerp(dc.Oy+camD*slot.Y, aOy, k)
		}
		dS = aS / SWS
		dOx = aOx - dS*slot.X
		dOy = aOy - dS*slot.Y
	}
	pk := M15Ease(M15Ramp(P, 0.15, 0.9))
	tc, tcPan := M15DeskThumbs(L.Thumbs, w, h)
	iS, iOy := tc.S, tc.Oy
	S := M15Lerp(aS, iS, pk)
	Ox := M15Lerp(aOx, w/2, pk)
	Oy := M15Lerp(aOy, iOy, pk)
	out.Scene = M15Cam{S, Ox, Oy}
	agentsOnly := 1 - M15Ramp(zIn, m15AgentsOnly0, m15AgentsOnly1)
	out.AgentsOnly = agentsOnly
	deviceSeen := (1 - M15Ramp(zIn, -0.4, -0.05)) * (1 - pc) * (1 - agentsOnly)
	out.Device = M15Layer{M15Cam{dS, dOx, dOy}, deviceSeen}
	vS := dS / screenK
	out.Devices = M15Layer{M15Cam{vS, dOx, dOy + dS*L.Device.Box.CY}, (1 - M15Ramp(zIn, -1.4, -1.05)) * (1 - pc)}

	// The wash: the workspace's own ground.
	inTile := M15Ramp(zIn, -0.6, m15TileGone1)
	wb := bA
	if zIn < 0 {
		wb = M15GroupBox
	}
	tb := L.Thumbs.Box
	if tcPan > 0 {
		tb = Box{W: L.Thumbs.Box.W, H: h / iS, CY: (h/2 - iOy) / iS}
	}
	sheetIn := M15Ramp(I, 0, 0.4)
	if st.Dir == M15Agents {
		sheetIn = M15Ramp(z, 2, 2.4)
	}
	out.Wash.SX = M15Lerp(M15Lerp(0.2, wb.W/m15WashW, M15Ease(z)), tb.W/m15WashW, pc)
	out.Wash.SY = M15Lerp(M15Lerp(0.42, wb.H/m15WashH, M15Ease(z)), tb.H/m15WashH, pc)
	out.Wash.Y = M15Lerp(M15Lerp(-10, wb.CY, M15Ease(z)), tb.CY, pc)
	out.Wash.O = M15Lerp(0.6, 0.55, M15Ease(z)) * (1 - sheetIn) * inTile

	// The agents: from the tile's fan to the crew, on to the card, to the shelf as the thumbs unfold.
	gone := 1 - M15Ramp(P, 0, 0.25)
	cardAmt := func(id string) float64 {
		switch id {
		case st.Focus:
			return M15Clamp01(z - 1)
		case st.Leaving:
			return st.LeavingAmt
		}
		return 0
	}
	shelf := ShelfRowOf(L.Thumbs.Shelf, 0, 1/iS)
	shelfS := GroupFace / (64 * iS)
	// THE FOLD round the hovered agent: at the crew only, reckoned on the crew's own places.
	rest := L.Crew.At
	foldW := 0.0
	if _, ok := rest[st.Hover]; ok && st.HoverAmt > 0.001 {
		foldW = FoldWeight(st.HoverAmt, z, pc)
	}
	fold := NewCrewFold(rest, m.Ties, st.Hover, foldW)
	out.Faces = map[string]M15Face{}
	for i, a := range m.Agents {
		zi := z
		if z > 1 {
			zi = 1 + cardAmt(a.ID)
		}
		far, ok := L.Stack[a.ID]
		if !ok {
			far = M15Fan{S: 0.84}
		}
		mid := L.Crew.At[a.ID]
		fi := float64(min(i, 6))
		t := M15Ease(M15Ramp(z, fi*0.03, 0.8+fi*0.03))
		x := M15Lerp(far.X, mid.X, t)
		y := M15Lerp(far.Y, mid.Y, t)
		s := M15Lerp(far.S, 1, t) * M15Lerp(1, 0.62, M15Ease(M15Clamp01(zi-1)))
		r := M15Lerp(far.R, 0, t)
		fa := fold.Agent(a.ID, mid)
		x += fa.DX
		y += fa.DY
		s *= fa.K
		ei := float64(min(i, 8))
		pm := M15Ease(M15Ramp(P, 0.02*ei, 0.44+0.02*ei))
		onShelf := M15Lerp(1, shelf.O[a.ID], pm)
		x = M15Lerp(x, shelf.X[a.ID], pm)
		y = M15Lerp(y, L.Thumbs.Shelf.Y, pm)
		s = M15Lerp(s, shelfS, pm)
		cBase := M15Ramp(zi, 1.3, 1.85) * gone
		ce := M15Ease(cBase)
		out.Faces[a.ID] = M15Face{
			X: x, Y: y, O: onShelf * fa.Back, R: r * (1 - pm), S: s, Lift: jsRound(fa.Lift*20) / 20, rawLift: fa.Lift,
			AvO:    M15Ramp(zIn, -1, -0.6) * (1 - M15Ramp(iz*pc, 0, 0.35)),
			CardKX: M15Lerp(64.0/260, 1, ce) * M15Lerp(1, shelfS, pm),
			CardKY: M15Lerp(64.0/244, 1, ce) * M15Lerp(1, shelfS, pm),
			CardO:  cBase,
		}
	}
	// The crew's light at rest, where the agents rest; and the fold's faces.
	tieIn := TieIn(z, P)
	if st.Light != "" && st.Light != "hover" && tieIn > 0.01 {
		out.Glow = RestLight(st.Light, rest, m.Ties)
	}
	out.GlowO = RestLightOpacity(st.Light, len(out.Glow) > 0, tieIn, foldW)
	out.Fold = fold.Faces()
	out.FoldO = foldW * tieIn
	return out
}
