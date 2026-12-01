package zoom

import "math"

// The cameras on a phone (zoom-camera.ts · phoneCamera, phoneThumbs,
// crewLabelAt): the crew's own width fills the screen (at most 1:1) and a
// taller crew scrolls instead of shrinking; the thumbnails' grid the same.

const (
	// P6PhoneMargin is the room kept round the crew and the grid on a phone (PHONE_MARGIN).
	P6PhoneMargin = 12
	// P6PhoneBar is the stop bar's room at a phone's foot (PHONE_BAR).
	P6PhoneBar = 58
	// p6PhoneLabelH is a phone's workspace label at most: seal over totals, two lines (PHONE_LABEL_H).
	p6PhoneLabelH = 56
)

// p6FaceReach is how far a face's words, coins and card reach round its anchor (FACE_REACH).
var p6FaceReach = struct{ Left, Right, Top, Bottom float64 }{100, 110, 56, 116}

// P6Cam is a camera: scene point p is drawn at O + p·S; PanMax is how far it scrolls.
type P6Cam struct{ S, Ox, Oy, PanMax float64 }

// P6CrewLabelAt is the workspace's label over the crew (crewLabelAt): on a
// desk 70 in from the box's left, 90 over the top row; on a phone at the
// faces' left reach, ending above their top reach, as tall as it is drawn (k).
func P6CrewLabelAt(c Crew, narrow bool, k float64) Pos {
	top := 0.0
	for _, p := range c.At {
		top = math.Min(top, p.Y)
	}
	if !narrow {
		return Pos{-c.Box.W/2 + 70, top - 90}
	}
	minX := c.Next.X
	for _, p := range c.At {
		minX = math.Min(minX, p.X)
	}
	return Pos{minX - p6FaceReach.Left, top - p6FaceReach.Top - 8 - p6PhoneLabelH*k}
}

// P6PhoneCrew is phoneCamera at the crew (z = 1), scrolled pan px down.
func P6PhoneCrew(c Crew, w, h, pan float64) P6Cam {
	spots := []Pos{c.Next}
	for _, p := range c.At {
		spots = append(spots, p)
	}
	minX := P6CrewLabelAt(c, true, 1).X
	maxX := math.Inf(-1)
	for _, p := range spots {
		minX = math.Min(minX, p.X-p6FaceReach.Left)
		maxX = math.Max(maxX, p.X)
	}
	maxX += p6FaceReach.Right
	S := math.Min(1, (w-P6PhoneMargin*2)/(maxX-minX))
	label := P6CrewLabelAt(c, true, math.Max(1, 1/S))
	minY, maxY := label.Y, math.Inf(-1)
	for _, p := range spots {
		minY = math.Min(minY, p.Y-p6FaceReach.Top)
		maxY = math.Max(maxY, p.Y)
	}
	maxY += p6FaceReach.Bottom
	panMax := math.Max(0, (maxY-minY)*S-(h-P6PhoneBar-P6PhoneMargin*2))
	p := math.Min(math.Max(pan, 0), panMax)
	oy := (h-P6PhoneBar)/2 - ((minY+maxY)/2)*S
	if panMax > 0 {
		oy = P6PhoneMargin - minY*S - p
	}
	return P6Cam{S: S, Ox: w/2 - ((minX+maxX)/2)*S, Oy: oy, PanMax: panMax}
}

// P6PhoneThumbs is phoneThumbs: the grid fills the screen's width (at most
// 1:1) and a taller grid scrolls (pan, from its top).
func P6PhoneThumbs(box Box, w, h, pan float64) P6Cam {
	S := math.Min(1, (w-P6PhoneMargin*2)/box.W)
	panMax := math.Max(0, box.H*S-(h-P6PhoneBar-P6PhoneMargin*2))
	p := math.Min(math.Max(pan, 0), panMax)
	oy := (h-P6PhoneBar)/2 - box.CY*S
	if panMax > 0 {
		oy = P6PhoneMargin - (box.CY-box.H/2)*S - p
	}
	return P6Cam{S: S, Ox: w / 2, Oy: oy, PanMax: panMax}
}
