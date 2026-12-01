package app

import (
	"encoding/json"
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// TeamGraphThumb.tsx in New workspace · FROM TEMPLATE (WorkspaceCreateSheet):
// the templates ref-p7-shots.mjs · templates names (change them together).
const p7Preview = `{"items":[
 {"id":"p","kind":"terminal","name":"Planner","position":{"x":0,"y":0},"size":{"width":300,"height":200}},
 {"id":"r","kind":"terminal","name":"Reviewer","position":{"x":420,"y":40},"size":{"width":300,"height":200}},
 {"id":"n","kind":"note","name":"release-checklist","position":{"x":160,"y":320},"size":{"width":240,"height":160}},
 {"id":"b","kind":"browser","name":"Release notes","position":{"x":620,"y":300},"size":{"width":400,"height":300}}],
 "cables":[{"a":"p","b":"r"},{"a":"p","b":"n"},{"a":"r","b":"b"}]}`

func p7Templates(t *testing.T) []source.WorkspaceTemplate {
	var g source.TeamGraph
	if err := json.Unmarshal([]byte(p7Preview), &g); err != nil {
		t.Fatal(err)
	}
	return []source.WorkspaceTemplate{{Name: "Release crew", SavedAt: 2000, TerminalCount: 2, Preview: &g}, {Name: "Docs Site", SavedAt: 1000, TerminalCount: 1}}
}

func TestP7ParityNewTemplate(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.creating = &workspaceCreate{dir: "~", templates: p7Templates(t)}
	// The sheet, and the template's shape on its own.
	p7Shot(t, "new-template", s, image.Rect(410, 176, 770, 584), 4.5, .06)
	p7Shot(t, "new-template", s, image.Rect(594, 312, 756, 422), 4.5, .06)
	p7Shot(t, "new-template", s, image.Rect(602, 320, 722, 376), 4.5, .06) // the thumb alone
}
