package zoom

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
