package source

import (
	"context"
	"errors"
	"net/url"
	"strings"
)

// THE NOTES COME BEHIND THE DOCUMENT (src/main/canvas-light.ts). Of a machine's 1.24 MB workspace
// document 704 KB were the bodies of its notes, and none of them is in the first picture. This
// client asks for its documents light (notesAsk, with the tag's ask): a long note comes as its
// head, saying its whole length and which body it is, and the app reads the bodies it does not hold
// in one read, after its first picture (app/note_bodies.go). A machine from before this takes
// no notice and sends its notes whole.
const notesAsk = "notes=later"

// StreamOpened is said once by a stream that sends light documents, when its opening frames are
// out (mobile-api.ts · send("opened")): what the app waits for before it reads the bodies.
const StreamOpened Kind = "stream-opened"

// NoteBody is a note's whole words and which body they are (canvas-light.ts · noteTag).
type NoteBody struct {
	Tag     string `json:"tag"`
	Content string `json:"content"`
}

// NoteBodyReader is a source whose documents come light: it reads the bodies they left out.
type NoteBodyReader interface {
	// NoteBodies reads the bodies of the notes named, of the workspace this client sits at.
	NoteBodies(ctx context.Context, ids []string) (map[string]NoteBody, error)
}

// noteBodiesNamed is the most notes one read names in its address; more than that asks for all.
const noteBodiesNamed = 40

func (r *Remote) NoteBodies(ctx context.Context, ids []string) (map[string]NoteBody, error) {
	if r.API.NoRouteSchema {
		return nil, errors.New("this road sends its notes whole")
	}
	asked := "all"
	if len(ids) <= noteBodiesNamed {
		asked = url.QueryEscape(strings.Join(ids, ","))
	}
	var out struct {
		Bodies map[string]NoteBody `json:"bodies"`
	}
	if err := r.API.Get(ctx, r.seatedPath("/api/workspace?bodies="+asked), &out); err != nil {
		return nil, err
	}
	return out.Bodies, nil
}
