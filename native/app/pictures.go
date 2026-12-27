package app

import (
	"fmt"
	"strings"
	"sync"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A prompt's pictures (pictures/PictureStrip.tsx, use-picture.ts,
// picture-cache.ts, pictures.css): the screenshots a turn's words name by
// path, and Claude Code's own pastes, drawn small under the prompt in CHAT
// and LOG, each read once it is first painted and kept (80 at most, the
// oldest let go). A tap shows one at the width of the bubble.

// TraceImage is one of Claude Code's own pasted images: the i-th image block of record uuid, shown as "Image #n".
type TraceImage struct {
	UUID string `json:"uuid"`
	I    int    `json:"i"`
	N    *int   `json:"n,omitempty"`
}

// Picture is one picture of a prompt.
// Kind is "image", "video" or "pdf" (pictureKindOf): a video or a PDF is drawn as the picture QuickLook made
// of it (prompt-image.ts), and a tap opens it in a browser card (media_open.go).
type Picture struct {
	Key    string
	Ref    source.ImageRef
	Label  string
	Pasted bool
	Kind   string
}

func imageRefKey(r source.ImageRef) string {
	if r.Path != "" {
		return "path:" + r.Path
	}
	return fmt.Sprintf("block:%s:%s:%s:%d", r.TerminalID, r.File, r.UUID, r.I)
}

// picturesOfTurn is a turn's pictures: Claude Code's pastes, then the screenshots its words name.
func picturesOfTurn(b TraceBlock, terminalID string) []Picture {
	var out []Picture
	if terminalID != "" && b.File != "" {
		for _, im := range b.Images {
			ref := source.ImageRef{TerminalID: terminalID, File: b.File, UUID: im.UUID, I: im.I}
			label := "Image"
			if im.N != nil {
				label = fmt.Sprintf("Image #%d", *im.N)
			}
			out = append(out, Picture{imageRefKey(ref), ref, label, true, "image"})
		}
	}
	for _, p := range imagePathsIn(b.Prompt) {
		ref := source.ImageRef{Path: p}
		out = append(out, Picture{imageRefKey(ref), ref, p[strings.LastIndexByte(p, '/')+1:], false, pictureKindOf(p)})
	}
	return out
}

// pictureKept is how many pictures stay read.
const pictureKept = 80

type pictureState int

const (
	picWaiting pictureState = iota
	picLoading
	picShown
	picMissing
)

// rowSide is the long side a row's picture is read at: 112 points at three pixels each.
const rowSide = 336

type picture struct {
	queued bool
	state  pictureState
	img    ui.ImageSource
	w, h   float32
	open   bool
	// whole: img is the picture as it is, not the small one a row is drawn with; asking: it is on its way.
	whole, asking bool
}

type pictureCache struct {
	mu    sync.Mutex
	held  map[string]*picture
	order []string
}

func (pc *pictureCache) get(key string) *picture {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	if pc.held == nil {
		pc.held = map[string]*picture{}
	}
	p, ok := pc.held[key]
	if !ok {
		p = &picture{}
		pc.held[key] = p
	}
	return p
}

// claim is true once per picture: the first paint that should read it.
func (pc *pictureCache) claim(p *picture) bool {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	if p.queued {
		return false
	}
	p.queued = true
	return true
}

// touch keeps key newest, and lets the oldest go past the bound.
func (pc *pictureCache) touch(key string) {
	pc.mu.Lock()
	defer pc.mu.Unlock()
	for i, k := range pc.order {
		if k == key {
			pc.order = append(pc.order[:i], pc.order[i+1:]...)
			break
		}
	}
	pc.order = append(pc.order, key)
	for len(pc.order) > pictureKept {
		delete(pc.held, pc.order[0])
		pc.order = pc.order[1:]
	}
}

// loadPicture reads a picture once, small: started the first time its thumb is painted.
func (s *Store) loadPicture(key string, ref source.ImageRef) {
	p := s.deep.pictures.get(key)
	if p.state != picWaiting {
		return
	}
	p.state = picLoading
	s.deep.pictures.touch(key)
	ref.Side = rowSide
	s.readPicture(key, p, ref)
}

// loadWhole reads the picture itself, for one opened that is shown small. The small one stands,
// at the picture's own shape, until it is here; one that does not come is asked for at the next opening.
func (s *Store) loadWhole(key string, ref source.ImageRef) {
	p := s.deep.pictures.get(key)
	if p.whole || p.asking || p.state != picShown {
		return
	}
	s.deep.pictures.touch(key)
	ref.Side = 0
	s.readPicture(key, p, ref)
}

func (s *Store) readPicture(key string, p *picture, ref source.ImageRef) {
	reader, ok := s.src.(source.Pictures)
	if !ok {
		p.state = picMissing
		return
	}
	p.asking = true
	ctx := s.ctx
	go func() {
		_, data, err := reader.ReadImage(ctx, ref)
		var img ui.ImageSource
		var w, h float32
		if err == nil && len(data) > 0 {
			if dec, derr := ui.DecodeImage(data); derr == nil {
				img = dec
				if sz, ok := dec.(interface{ Size() (int, int) }); ok {
					iw, ih := sz.Size()
					w, h = float32(iw), float32(ih)
				}
			}
		}
		s.update(func() {
			p.asking = false
			if img == nil {
				if p.img == nil {
					p.state = picMissing
				}
				return
			}
			p.state, p.img, p.w, p.h = picShown, img, w, h
			// Asked small and longer than that, it is an older machine's: the picture itself.
			p.whole = ref.Side == 0 || max(w, h) > float32(ref.Side)
			if p.open {
				s.loadWhole(key, ref) // opened before the small one was here
			}
		})
	}()
}

// pictureStrip draws a prompt's pictures, right-aligned under its bubble, at most 80% of w. a is the agent whose
// turn it is: a video or a PDF opens in a browser card given to it (media_open.go).
func (s *Store) pictureStrip(c *ui.Context, k Ink, a *FleetAgent, pics []Picture, w float32) {
	if len(pics) == 0 {
		return
	}
	ui.Row(c).Width(w).Padding(0, 4, 0, 0).Justify(ui.End).Children(func() {
		ui.Row(c).MaxWidth(w * 0.8).Wrap().Gap(6).Justify(ui.End).Children(func() {
			for _, pic := range pics {
				pic := pic
				p := s.deep.pictures.get(pic.Key)
				tw, th := float32(112), float32(84)
				if p.open && p.state == picShown && p.w > 0 {
					tw = min(w*0.8, 560)
					th = min(tw*p.h/p.w, 520)
				}
				tapFeel(ui.Box(c).Size(tw, th).Radius(k.R(8)).Clip().Background(k.Ink.Alpha(0.06)).InsetShadow(0, 0, 0, 1, k.Hair2).
					Key("pic-"+pic.Key).Label(pic.Label).
					Draw(func(*ui.Painter, ui.Rect) {
						if s.deep.pictures.claim(p) {
							s.update(func() { s.loadPicture(pic.Key, pic.Ref) })
						}
					}).
					OnClick(func() {
						if pic.Kind == "video" || pic.Kind == "pdf" {
							s.openMediaCard(a, pic.Ref.Path)
							return
						}
						if p.open = !p.open; p.open {
							s.loadWhole(pic.Key, pic.Ref)
						}
					}), k.Ink, k.R(8)).Children(func() {
					switch p.state {
					case picShown:
						fit := ui.Cover
						if p.open {
							fit = ui.Contain
						}
						ui.Image(c, p.img).Fill().Fit(fit)
					case picMissing:
						ui.Text(c, pic.Label).Font(Mono).FontSize(10).LineHeight(1.2).TextColor(k.InkSoft).Wrap().TextAlign(ui.Center).
							Padding(4).Fill().Attach(ui.AnchorCenter, ui.AnchorCenter)
					default:
						ui.Box(c).Fill().Opacity(0.55)
					}
					if p.open && p.asking {
						ui.Text(c, "Reading the picture…").Font(Mono).FontSize(9.5).FontWeight(600).TextColor(ui.Hex("#fff")).
							Background(ui.RGBA(0, 0, 0, 140.0/255)).Padding(1, 5).Radius(k.R(4)).Absolute().Right(4).Bottom(4).PassThrough()
					}
					if pic.Pasted {
						ui.Text(c, pic.Label).Font(Mono).FontSize(9.5).FontWeight(600).TextColor(ui.Hex("#fff")).
							Background(ui.RGBA(0, 0, 0, 140.0/255)).Padding(1, 5).Radius(k.R(4)).Absolute().Left(4).Bottom(4)
					} else if badge := mediaBadge(pic.Kind); badge != "" {
						ui.Text(c, badge).Font(Mono).FontSize(9.5).FontWeight(600).TextColor(ui.Hex("#fff")).
							Background(ui.RGBA(0, 0, 0, 140.0/255)).Padding(1, 5).Radius(k.R(4)).Absolute().Left(4).Bottom(4).PassThrough()
					}
				})
			}
		})
	})
}
