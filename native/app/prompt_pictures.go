package app

import (
	"math"
	"path"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE DRAFT'S PICTURES, DRAWN (pictures/PictureStrip.tsx in the box, pictures.css · .cr-prompt-pics):
// each picture the draft names by path is a 56×42 thumb, 6 round, cover-cropped, read once through
// the pictures' cache the transcript uses (pictures.go · loadPicture; the same file seen there is
// not read again). While it is read the blank breathes (cr-pic-wait: down to 55% and back over
// 1.4 s); a picture that cannot be read shows its name. Its × (.cr-pic-x) is an 18px round button
// at the thumb's top right, white on 60% black, and takes it out of the draft; Backspace in a box
// with no words takes the last one out (prompt_input.go). The box shows the words, the paths ride
// at the draft's end. Until 12-04 the MyGo box drew each one as its file name only.

const (
	promptPicW, promptPicH = 56, 42
	promptFileMost         = 190 // a file's chip at its widest
	picBreath              = 1400 * time.Millisecond
)

// promptPictures draws the draft's pictures, left to right, over the box.
func (s *Store) promptPictures(c *ui.Context, k Ink, d *string) {
	tokens := pictureTokens(*d)
	if len(tokens) == 0 {
		steadyGap(c)
		return
	}
	// Chips are as wide as their names take: a row of them wraps rather than running past the box.
	ui.Row(c.Key("prompt-pics")).Wrap().Gap(6).Padding(2, 0, 0, 2).AlignSelf(ui.Start).Children(func() {
		for _, t := range tokens {
			s.promptPicture(c, k, d, imagePathTokens([]rune(t))[0].path)
		}
	})
}

// promptPicture is one thumb with its ×.
func (s *Store) promptPicture(c *ui.Context, k Ink, d *string, p string) {
	ref := source.ImageRef{Path: p}
	key := imageRefKey(ref)
	pic := s.deep.pictures.get(key)
	name := path.Base(p)
	// .cr-pic's ground: the ink at 6% over the box's card.
	// A file with no picture is its name: the chip is as wide as that takes, the × beside the words, not on them.
	picW := float32(promptPicW)
	if pic.state == picMissing {
		picW = max(picW, min(wordsWidth(c, name, Mono, 10, 0)+8+24+2, promptFileMost))
	}
	thumb := ui.Box(c.Key("prompt-pic-"+p)).Size(picW, promptPicH).Shrink(0).Radius(k.R(6)).Clip().
		Background(k.Card.Mix(k.Ink, 0.06)).InsetShadow(0, 0, 0, 1, k.Hair2).Label(name).Tooltip(name).
		// Read once it is first painted (use-picture.ts), as the transcript's thumbs are.
		Draw(func(*ui.Painter, ui.Rect) {
			if s.deep.pictures.claim(pic) {
				s.update(func() { s.loadPicture(key, ref) })
			}
		})
	waiting := pic.state == picWaiting || pic.state == picLoading
	if waiting {
		thumb.Opacity(picBreathAt(time.Now()))
		c.AnimationFrame()
	}
	thumb.Children(func() {
		switch pic.state {
		case picShown:
			ui.Image(c, pic.img).Fill().Fit(ui.Cover)
		case picMissing:
			// .cr-pic-name: 10px/1.2 mono; three lines of it, a longer one keeping its start and its extension.
			ui.Column(c).Fill().Justify(ui.Center).AlignItems(ui.Center).Padding(2, 24, 2, 8).Children(func() {
				ui.Text(c, name).Font(Mono).FontSize(10).LineHeight(1.2).TextColor(k.InkSoft).MaxLines(3).TruncateMiddle().Width(picW - 32)
			})
		default:
			steadyGap(c)
		}
		// What it is, when it is no picture (pictures.go · mediaBadge), at the foot as a pasted image's label.
		if badge := mediaBadge(pictureKindOf(p)); badge != "" && pic.state != picMissing {
			ui.Text(c, badge).Font(Mono).FontSize(8.5).FontWeight(600).LineHeight(1.2).TextColor(ui.Hex("#fff")).
				Background(ui.RGBA(0, 0, 0, 140.0/255)).Padding(0, 4).Radius(k.R(3)).Absolute().Left(3).Bottom(3).PassThrough()
		} else {
			steadyGap(c)
		}
		tapFeel(ui.Box(c).Absolute().Top(2).Right(2).Size(18, 18).Radius(k.R(9)).Background(ui.RGBA(0, 0, 0, 0.6)).
			AlignItems(ui.Center).Justify(ui.Center).Key("pic-off-"+p).Label("Remove "+name).
			Tooltip("Take it out of the prompt").OnClick(func() { *d = withoutPicture(*d, p) }), k.Ink, k.R(9)).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(12).FontWeight(600).LineHeight(1).TextColor(ui.Hex("#fff")).PassThrough()
		})
	})
}

// picBreathAt is cr-pic-wait's opacity at now: 1 → 0.55 → 1 over picBreath, eased in and out.
func picBreathAt(now time.Time) float32 {
	t := float64(now.UnixMilli()%picBreath.Milliseconds()) / float64(picBreath.Milliseconds())
	return float32(1 - 0.45*(1-math.Cos(2*math.Pi*t))/2)
}
