package app

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// PASTED PICTURES ON A BROWSER'S PAGE (clipboard-image.ts · picturesOf on the React console). A
// browser hands a pasted screenshot over only as a File on the paste event, which MyGo's web
// backend leaves out of what ReadClipboardData answers (it keeps the paste's text formats). The
// page (console_paste_js.go) holds the paste's pictures and sets PastedPictures; every paste that
// asks the clipboard for pictures (takeClipboardPictures) asks it first.

// PastedPicture is one picture of a paste: its type as the browser gives it, and its bytes.
type PastedPicture struct {
	Type string
	Data []byte
}

// PastedPictures, when set, answers a read of the pictures of the paste being handled, nil when
// it carries none. The read is taken: a second ask of the same paste answers nil. Off a browser it
// stays nil.
var PastedPictures func() func(context.Context) ([]PastedPicture, error)

// takePastedPictures puts the pasted pictures, when the page holds any, in the draft of to.
func (s *Store) takePastedPictures(to string) bool {
	if PastedPictures == nil {
		return false
	}
	read := PastedPictures()
	if read == nil {
		return false
	}
	stamp := strconv.FormatInt(time.Now().UnixMilli(), 10)
	s.attachInto(to, func(ctx context.Context, pr source.Prompting) ([]string, error) {
		pictures, err := read(ctx)
		if err != nil {
			return nil, err
		}
		return savePastedPictures(ctx, pr, pictures, stamp)
	})
	return true
}

// savePastedPictures is saveClipboardImages for pictures that say their own type: each saved
// under its pasted-image name (a stamp, -i past one), in order; any refusal refuses the lot.
func savePastedPictures(ctx context.Context, pr source.Prompting, pictures []PastedPicture, stamp string) ([]string, error) {
	if len(pictures) == 0 {
		return nil, errNoPictures
	}
	var paths []string
	for i, p := range pictures {
		st := stamp
		if len(pictures) > 1 {
			st += "-" + strconv.Itoa(i+1)
		}
		kind := p.Type
		if kind == "" {
			kind = "image/png"
		}
		path, err := saveAttachment(ctx, pr, imageAttachmentName(kind, st), p.Data)
		if err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, nil
}

var errNoPictures = errors.New("the paste's pictures could not be read")
