package app

import (
	_ "embed"
	"sync"

	"github.com/egoist/mygo/ui"
)

// ProductName is the name people see (owner 2026-12-20: Cookrew; the rename to gulpill waits).
const ProductName = "Cookrew"

//go:embed brand/symbol.svg
var brandSymbolSVG []byte

//go:embed brand/horizontal.svg
var brandHorizontalSVG []byte

//go:embed brand/logo.svg
var brandLogoSVG []byte

var (
	brandSymbolSVGImage     = sync.OnceValue(func() *ui.SVG { return ui.MustParseSVG(brandSymbolSVG) })
	brandHorizontalSVGImage = sync.OnceValue(func() *ui.SVG { return ui.MustParseSVG(brandHorizontalSVG) })
	brandLogoSVGImage       = sync.OnceValue(func() *ui.SVG { return ui.MustParseSVG(brandLogoSVG) })
)

func brandSymbol(c *ui.Context, width float32) ui.Element {
	return ui.Image(c, brandSymbolSVGImage()).Size(width, width*423/493).Label(ProductName)
}

func brandHorizontal(c *ui.Context, width float32) ui.Element {
	return ui.Box(c).Size(width, width*330/1357).Radius(8).Background(ui.RGB(0xff, 0xf9, 0xf1)).Children(func() { // round: brand artwork
		ui.Image(c, brandHorizontalSVGImage()).Fill().Label(ProductName)
	})
}

func brandWelcome(c *ui.Context, width float32) ui.Element {
	return ui.Box(c).Size(width, width*655/880).Radius(12).Background(ui.RGB(0xff, 0xf9, 0xf1)).Children(func() { // round: brand artwork
		ui.Image(c, brandLogoSVGImage()).Fill().Label(ProductName)
	})
}
