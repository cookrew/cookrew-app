package app

import (
	"image"
	"testing"
)

// p3HereSource is the desktop's own window: the remote desk is here, not away.
type p3HereSource struct{ parityDeskSource }

func (p3HereSource) Away() bool { return false }

// The source picker's sheet (use/SourceSheet.tsx) on its Windows tab, four
// windows with no picture yet. Data: ref-p3-shots.mjs · source-sheet.
func TestP3ParitySourceSheet(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	list := p3JSON[useSourceList](t, `{"state":"ready","message":null,"remote":null,"windowsNote":null,"screens":[],"windows":[
		{"id":"window:1","kind":"window","title":"Release notes","app":"Safari","thumb":null,"icon":null,"width":1200,"height":800},
		{"id":"window:2","kind":"window","title":"Terminal","app":"Terminal","thumb":null,"icon":null,"width":1200,"height":800},
		{"id":"window:3","kind":"window","title":"Figma — Dock","app":"Figma","thumb":null,"icon":null,"width":1200,"height":800},
		{"id":"window:4","kind":"window","title":"Notes","app":null,"thumb":null,"icon":null,"width":1200,"height":800}]}`)
	s.use.picker = &pickerState{tab: "windows", load: sourceLoad{Status: "ready", List: &list}}
	p3Shot(t, "source-sheet", s, image.Rect(140, 44, 1040, 716), 4.5, .06)
}
