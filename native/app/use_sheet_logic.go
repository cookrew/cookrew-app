package app

import (
	"encoding/json"
	"math"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The picker sheet's model (use/source-sheet.ts, shared/use-sources.ts) and
// where the remote bar stands beside the picture (use/remote-layout.ts).

type useSource struct {
	ID     string  `json:"id"`
	Kind   string  `json:"kind"` // window screen
	Title  string  `json:"title"`
	App    *string `json:"app"`
	Thumb  *string `json:"thumb"`
	Icon   *string `json:"icon"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type useSourceList struct {
	State       string              `json:"state"` // ready unavailable
	Windows     []useSource         `json:"windows"`
	Screens     []useSource         `json:"screens"`
	Message     *string             `json:"message"`
	Remote      *source.RemoteState `json:"remote"`
	WindowsNote *string             `json:"windowsNote"`
	PhoneScreen bool                `json:"phoneScreen,omitempty"`
}

// parseSourceList reads main's answer. Its state is taken as main typed it
// (use-sources.ts · UseSourceList), as the renderer takes it: only a card's
// status off the cast is re-read (parseRemoteState).
func parseSourceList(raw map[string]any) *useSourceList {
	if raw == nil {
		return nil
	}
	l := &useSourceList{PhoneScreen: raw["phoneScreen"] == true, Windows: []useSource{}, Screens: []useSource{}}
	if r, ok := raw["remote"].(map[string]any); ok {
		if b, err := json.Marshal(r); err == nil {
			json.Unmarshal(b, &l.Remote)
		}
	}
	l.State, _ = raw["state"].(string)
	if m, ok := raw["message"].(string); ok {
		l.Message = &m
	}
	if m, ok := raw["windowsNote"].(string); ok {
		l.WindowsNote = &m
	}
	rows := func(v any) []useSource {
		out := []useSource{}
		list, _ := v.([]any)
		for _, item := range list {
			o, ok := item.(map[string]any)
			if !ok {
				continue
			}
			s := useSource{}
			s.ID, _ = o["id"].(string)
			s.Kind, _ = o["kind"].(string)
			s.Title, _ = o["title"].(string)
			s.Width, _ = o["width"].(float64)
			s.Height, _ = o["height"].(float64)
			for key, at := range map[string]**string{"app": &s.App, "thumb": &s.Thumb, "icon": &s.Icon} {
				if v, ok := o[key].(string); ok {
					*at = &v
				}
			}
			out = append(out, s)
		}
		return out
	}
	l.Windows, l.Screens = rows(raw["windows"]), rows(raw["screens"])
	return l
}

// sourceLoad is source-sheet.ts · SourceLoad: loading, failed or ready.
type sourceLoad struct {
	Status string         `json:"status"`
	Error  string         `json:"error,omitempty"`
	List   *useSourceList `json:"list,omitempty"`
}

type sheetBodyOut struct {
	Kind    string              `json:"kind"` // loading failed remote note grid
	Text    string              `json:"text,omitempty"`
	State   *source.RemoteState `json:"state,omitempty"`
	Sources []useSource         `json:"sources,omitempty"`
}

// MarshalJSON says text wherever the kind has one, empty or not, as SheetBody does.
func (b sheetBodyOut) MarshalJSON() ([]byte, error) {
	type plain sheetBodyOut
	if b.Kind != "failed" && b.Kind != "note" {
		return json.Marshal(plain(b))
	}
	return json.Marshal(struct {
		Kind string `json:"kind"`
		Text string `json:"text"`
	}{b.Kind, b.Text})
}

var nothingOn = map[string]string{
	"windows": "No windows are open on this screen",
	"screens": "No displays were found",
	"phone":   "No windows are available for the phone screen",
}

// sheetBody is source-sheet.ts · sheetBody: never an empty grid.
func sheetBody(load sourceLoad, tab string) sheetBodyOut {
	switch load.Status {
	case "loading":
		return sheetBodyOut{Kind: "loading"}
	case "failed":
		return sheetBodyOut{Kind: "failed", Text: load.Error}
	}
	l := load.List
	if l.Remote != nil {
		return sheetBodyOut{Kind: "remote", State: l.Remote}
	}
	if l.State == "unavailable" {
		return sheetBodyOut{Kind: "note", Text: orStr(l.Message, nothingOn[tab])}
	}
	sources := l.Windows
	if tab == "screens" {
		sources = l.Screens
	}
	if len(sources) > 0 {
		return sheetBodyOut{Kind: "grid", Sources: sources}
	}
	if tab != "screens" && l.WindowsNote != nil {
		return sheetBodyOut{Kind: "note", Text: *l.WindowsNote}
	}
	return sheetBodyOut{Kind: "note", Text: nothingOn[tab]}
}

// firstTab is source-sheet.ts · firstTab.
func firstTab(l *useSourceList) string {
	if len(l.Windows) == 0 && len(l.Screens) > 0 {
		return "screens"
	}
	return "windows"
}

// autoUnlock is source-sheet.ts · autoUnlock: a locked Mac asks for unlock before anything else.
func autoUnlock(load sourceLoad, remoteDesktop bool, where, reach string) *remoteAction {
	if !remoteDesktop || load.Status != "ready" || load.List.Remote == nil || load.List.Remote.ID != "locked" {
		return nil
	}
	for _, a := range remoteView(load.List.Remote, where, nowMs(), reach).Actions {
		if a.ID == "unlock" {
			return &a
		}
	}
	return nil
}

func nowMs() float64 { return float64(time.Now().UnixMilli()) }

// ---- remote-layout.ts

type fitRect struct {
	Left   float64 `json:"left"`
	Top    float64 `json:"top"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// fitContain is browser-frame.ts · fitContain: the frame's letterbox in the view.
func fitContain(frameW, frameH, viewW, viewH float64) fitRect {
	if frameW <= 0 || frameH <= 0 || viewW <= 0 || viewH <= 0 {
		return fitRect{}
	}
	scale := math.Min(viewW/frameW, viewH/frameH)
	// float64(...) rounds each product, as JS does: unrounded, arm64 fuses it into the subtraction below.
	w, h := float64(frameW*scale), float64(frameH*scale)
	return fitRect{Left: (viewW - w) / 2, Top: (viewH - h) / 2, Width: w, Height: h}
}

const (
	pillWidth     = 64
	minRowWidth   = 320
	rowPreference = 0.85
	// rowHeightGuess is the row's height before it is measured: ours is drawn at it.
	rowHeightGuess = 44
)

type barBand struct {
	Place string  `json:"place"` // row pill
	Rect  fitRect `json:"rect"`
}

type remoteLayoutOut struct {
	Band *barBand `json:"band"`
	Area fitRect  `json:"area"`
}

// remoteLayout is remote-layout.ts · remoteLayout; barHeight < 0 is no bar.
func remoteLayout(vw, vh, fw, fh, barHeight float64) remoteLayoutOut {
	whole := fitRect{Width: math.Max(0, vw), Height: math.Max(0, vh)}
	if barHeight < 0 || vw <= 0 || vh <= 0 {
		return remoteLayoutOut{Area: whole}
	}
	rowH := math.Min(math.Max(0, barHeight), vh)
	row := remoteLayoutOut{Band: &barBand{"row", fitRect{Width: vw, Height: rowH}}, Area: fitRect{Top: rowH, Width: vw, Height: vh - rowH}}
	pw := math.Min(pillWidth, vw)
	pill := remoteLayoutOut{Band: &barBand{"pill", fitRect{Left: vw - pw, Width: pw, Height: vh}}, Area: fitRect{Width: vw - pw, Height: vh}}
	if vw < minRowWidth {
		return pill
	}
	if fw <= 0 || fh <= 0 {
		return row
	}
	asRow := fitContain(fw, fh, row.Area.Width, row.Area.Height)
	asPill := fitContain(fw, fh, pill.Area.Width, pill.Area.Height)
	if asRow.Width*asRow.Height < asPill.Width*asPill.Height*rowPreference {
		return pill
	}
	return row
}

func (r fitRect) contains(x, y float64) bool {
	return x >= r.Left && x < r.Left+r.Width && y >= r.Top && y < r.Top+r.Height
}

// hitArea is remote-layout.ts · hitArea: the band wins over a picture under it.
func hitArea(l remoteLayoutOut, picture fitRect, x, y float64) string {
	if l.Band != nil && l.Band.Rect.contains(x, y) {
		return "bar"
	}
	if picture.contains(x, y) {
		return "picture"
	}
	return "margin"
}
