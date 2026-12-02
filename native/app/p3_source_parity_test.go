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

// RemotePanel where it stands in the picker (.sp-remote, the sheet's ink):
// Remote desktop at the Mac itself, Screen Recording off.
// Data: ref-p3-shots.mjs · remote-panel. The crop is the panel's own box.
func TestP3ParityRemotePanel(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	list := p3JSON[useSourceList](t, `{"state":"ready","message":null,"windowsNote":null,"windows":[],"screens":[],
		"remote":{"id":"needs-screen-recording","platform":"darwin","build":{"settingsName":"Cookrew","sourceBuild":false,"restart":"self","agents":"keep"},
		"then":null,"detail":null,"lastSeenAt":null,"until":null,"waiting":false}}`)
	s.use.picker = &pickerState{tab: "screens", remoteDesktop: true, tabChosen: true, load: sourceLoad{Status: "ready", List: &list}}
	p3Shot(t, "remote-panel", s, image.Rect(350, 215, 830, 378), 4.5, .06)
}

// RemoteHostBanner over the header: Ada controlling Main display, the Mac
// kept awake. Data: ref-p3-shots.mjs · host-banner.
func TestP3ParityHostBanner(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.use.host = &remoteHostView{Rows: []remoteSessionRow{{Key: "k1", Who: "Ada", Card: "c1", CardName: "Main display", Mode: "controlling", Since: 1}}, Awake: true}
	// The pill with its shadow, then the pill's own box alone.
	p3Shot(t, "host-banner", s, image.Rect(418, 2, 762, 60), 4.5, .06)
	p3Shot(t, "host-banner", s, image.Rect(424, 8, 756, 54), 4.5, .06)
}
