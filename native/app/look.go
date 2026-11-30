package app

import (
	_ "embed"
	"encoding/json"

	"github.com/egoist/mygo/ui"
)

//go:generate node ../parity/oracle/skins.mjs --write

//go:embed swatches.json
var swatchData []byte

type swatch struct {
	Paper, Card, Ink, Muted, Accent, OnAccent string
}

type palette struct {
	ground, card, ink, muted, accent, onAccent ui.Color
}

var swatches = func() map[string]struct{ Light, Dark swatch } {
	var data map[string]struct{ Light, Dark swatch }
	if err := json.Unmarshal(swatchData, &data); err != nil {
		panic(err)
	}
	return data
}()

func colors(id string, dark bool) palette {
	pair, ok := swatches[id]
	if !ok {
		pair = swatches["ink"]
	}
	s := pair.Light
	if dark {
		s = pair.Dark
	}
	return palette{ui.Hex(s.Paper), ui.Hex(s.Card), ui.Hex(s.Ink), ui.Hex(s.Muted), ui.Hex(s.Accent), ui.Hex(s.OnAccent)}
}
